package service

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/sicecep/carelog/internal/domain"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// Medication plans (PRD §6.12 HRC-002, RFC §21.7). A change never rewrites a
// plan: it closes it and starts a replacement, so past doses keep the
// schedule that was in force when they were due.

var (
	ErrMedicationPlanNotFound error = healthError{"not_found", "Medication not found.", 404}
	ErrMedicationPlanClosed   error = healthError{"medication_plan_closed", "This medication was already stopped or changed. Reload to see the latest version.", 409}
)

// Plan statuses as the API reports them.
const (
	PlanStatusActive    = "active"
	PlanStatusScheduled = "scheduled" // starts on a later day
	PlanStatusEnded     = "ended"     // ends_on has passed
	PlanStatusStopped   = "stopped"
	PlanStatusPaused    = "paused" // closed by archiving the recipient
)

// MedicationPlanInput is what the owner fills in.
type MedicationPlanInput struct {
	Name            string   `json:"name"`
	DoseText        string   `json:"dose_text"`
	MealInstruction string   `json:"meal_instruction"` // "" = none
	Note            string   `json:"note"`
	Times           []string `json:"times"`    // "HH:MM", local
	Weekdays        []int    `json:"weekdays"` // ISO; empty = every day
	StartOn         string   `json:"start_on"` // "YYYY-MM-DD", workspace day
	EndsOn          string   `json:"ends_on"`  // "" = no end
}

// MedicationPlan is the current version of one medicine's schedule.
type MedicationPlan struct {
	ID uuid.UUID `json:"id"`
	MedicationPlanInput
	Status string `json:"status"`
	// StoppedOn is the workspace day a stopped or paused plan ended, "" otherwise.
	StoppedOn string `json:"stopped_on"`
}

// planCloseGap puts a closed plan's end just after its last recorded dose.
const planCloseGap = time.Microsecond

var allWeekdays = []int{1, 2, 3, 4, 5, 6, 7}

// validateMedicationPlan trims and normalizes in, then checks it. An edit may
// keep a start date in the past; a new plan may not.
func validateMedicationPlan(in *MedicationPlanInput, today string, editing bool) []RecipientError {
	var errs []RecipientError
	add := func(field, msg string) { errs = append(errs, RecipientError{Field: field, Message: msg}) }
	text := func(field string, v *string, max int, required bool) {
		*v = strings.TrimSpace(*v)
		switch {
		case strings.ContainsRune(*v, 0):
			add(field, "must not contain NUL characters")
		case required && *v == "":
			add(field, "is required")
		case tooLong(*v, max):
			add(field, fmt.Sprintf("must be at most %d characters", max))
		}
	}
	text("name", &in.Name, domain.MedicationNameMax, true)
	text("dose_text", &in.DoseText, domain.MedicationDoseMax, true)
	text("note", &in.Note, domain.MedicationNoteMax, false)
	in.MealInstruction = strings.TrimSpace(in.MealInstruction)
	if in.MealInstruction != "" && !domain.IsValidMealInstruction(in.MealInstruction) {
		add("meal_instruction", "is not a known meal instruction")
	}

	in.Times = normalizeTimes(in.Times)
	switch {
	case len(in.Times) == 0:
		add("times", "at least one time is required")
	case len(in.Times) > domain.MaxDoseTimes:
		add("times", fmt.Sprintf("at most %d times", domain.MaxDoseTimes))
	default:
		for _, t := range in.Times {
			if _, _, err := parseHHMM(t); err != nil {
				add("times", "must be HH:MM, 00:00 to 23:59")
				break
			}
		}
	}

	in.Weekdays = normalizeWeekdays(in.Weekdays)
	for _, d := range in.Weekdays {
		if d < 1 || d > 7 {
			add("weekdays", "must be 1 (Monday) to 7 (Sunday)")
			break
		}
	}

	in.StartOn = strings.TrimSpace(in.StartOn)
	if in.StartOn == "" {
		in.StartOn = today
	}
	in.EndsOn = strings.TrimSpace(in.EndsOn)
	start, err := time.Parse(dayLayout, in.StartOn)
	switch {
	case err != nil:
		add("start_on", "must be a date, YYYY-MM-DD")
	case !editing && in.StartOn < today:
		add("start_on", "must not be in the past")
	}
	if in.EndsOn != "" {
		end, endErr := time.Parse(dayLayout, in.EndsOn)
		switch {
		case endErr != nil:
			add("ends_on", "must be a date, YYYY-MM-DD")
		case err == nil && end.Before(start):
			add("ends_on", "must not be before start_on")
		}
	}
	return errs
}

func normalizeTimes(times []string) []string {
	out := make([]string, 0, len(times))
	for _, t := range times {
		out = append(out, strings.TrimSpace(t))
	}
	slices.Sort(out)
	return slices.Compact(out)
}

func normalizeWeekdays(days []int) []int {
	if len(days) == 0 {
		return slices.Clone(allWeekdays)
	}
	out := slices.Clone(days)
	slices.Sort(out)
	return slices.Compact(out)
}

// MedicationPlans lists the current version of every medicine, newest first.
func (s *HealthService) MedicationPlans(ctx context.Context, a HealthActor) ([]MedicationPlan, error) {
	if !CanAccessHealth(a.Role, HealthSectionMedication, false) {
		return nil, ErrHealthForbidden
	}
	if err := s.requireHealthRecords(ctx, a); err != nil {
		return nil, err
	}
	r, err := requireRecipient(ctx, s.Queries, a, false)
	if err != nil {
		return nil, err
	}
	loc, err := LoadWorkspaceLocation(ctx, s.Queries, r.WorkspaceID)
	if err != nil {
		return nil, err
	}
	return s.listPlans(ctx, s.Queries, a, loc)
}

func (s *HealthService) listPlans(ctx context.Context, q store.Querier, a HealthActor, loc *time.Location) ([]MedicationPlan, error) {
	rows, err := q.ListMedicationPlans(ctx, store.ListMedicationPlansParams{WorkspaceID: a.WorkspaceID, RecipientID: a.RecipientID})
	if err != nil {
		return nil, fmt.Errorf("list medication plans: %w", err)
	}
	now := s.now()
	out := make([]MedicationPlan, 0, len(rows))
	for _, r := range rows {
		out = append(out, toMedicationPlan(r, now, loc))
	}
	return out, nil
}

// AddMedicationPlan starts a new plan at the later of now and the start of
// its first day.
func (s *HealthService) AddMedicationPlan(ctx context.Context, a HealthActor, in MedicationPlanInput) (MedicationPlan, error) {
	loc, err := s.checkPlanWrite(ctx, a, true)
	if err != nil {
		return MedicationPlan{}, err
	}
	now := s.now()
	if errs := validateMedicationPlan(&in, LocalDay(now, loc), false); len(errs) > 0 {
		return MedicationPlan{}, ErrValidation{Errors: errs}
	}
	current, err := s.listPlans(ctx, s.Queries, a, loc)
	if err != nil {
		return MedicationPlan{}, err
	}
	running := 0
	for _, p := range current {
		if p.Status == PlanStatusActive || p.Status == PlanStatusScheduled {
			running++
		}
	}
	if running >= domain.MaxActiveMedicationPlans {
		return MedicationPlan{}, ErrValidation{Errors: []RecipientError{{
			Field: "medications", Message: fmt.Sprintf("at most %d medications at a time", domain.MaxActiveMedicationPlans),
		}}}
	}
	row, err := createPlan(ctx, s.Queries, a, in, laterOf(now, dayStart(in.StartOn, loc)), uuid.Nil)
	if err != nil {
		return MedicationPlan{}, err
	}
	return toMedicationPlan(row, now, loc), nil
}

// UpdateMedicationPlan closes the plan and returns its replacement. Doses
// already recorded stay with the old plan, even one recorded early.
func (s *HealthService) UpdateMedicationPlan(ctx context.Context, a HealthActor, id uuid.UUID, in MedicationPlanInput) (MedicationPlan, error) {
	loc, err := s.checkPlanWrite(ctx, a, true)
	if err != nil {
		return MedicationPlan{}, err
	}
	now := s.now()
	if errs := validateMedicationPlan(&in, LocalDay(now, loc), true); len(errs) > 0 {
		return MedicationPlan{}, ErrValidation{Errors: errs}
	}
	var out MedicationPlan
	err = s.inTx(ctx, func(q *store.Queries) error {
		boundary, err := closePlan(ctx, q, a, id, now)
		if err != nil {
			return err
		}
		// From the boundary, not the old plan's start: a plan that has not
		// begun can be moved to an earlier day.
		row, err := createPlan(ctx, q, a, in, laterOf(boundary, dayStart(in.StartOn, loc)), id)
		if err != nil {
			return err
		}
		out = toMedicationPlan(row, now, loc)
		return nil
	})
	return out, err
}

// StopMedicationPlan ends the plan now, or just after its last recorded dose.
func (s *HealthService) StopMedicationPlan(ctx context.Context, a HealthActor, id uuid.UUID) error {
	if _, err := s.checkPlanWrite(ctx, a, false); err != nil {
		return err
	}
	now := s.now()
	return s.inTx(ctx, func(q *store.Queries) error {
		_, err := closePlan(ctx, q, a, id, now)
		return err
	})
}

// checkPlanWrite runs the write checks in order: role, recipient, consent.
func (s *HealthService) checkPlanWrite(ctx context.Context, a HealthActor, needConsent bool) (*time.Location, error) {
	if !CanAccessHealth(a.Role, HealthSectionMedication, true) {
		return nil, ErrHealthForbidden
	}
	if err := s.requireHealthRecords(ctx, a); err != nil {
		return nil, err
	}
	r, err := requireRecipient(ctx, s.Queries, a, true)
	if err != nil {
		return nil, err
	}
	if needConsent {
		if err := requireConsent(ctx, s.Queries, a); err != nil {
			return nil, err
		}
	}
	return LoadWorkspaceLocation(ctx, s.Queries, r.WorkspaceID)
}

func (s *HealthService) inTx(ctx context.Context, fn func(q *store.Queries) error) error {
	if s.Pool == nil {
		return errors.New("health service: no database pool")
	}
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin tx: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := fn(s.Queries.WithTx(tx)); err != nil {
		return err
	}
	if err := tx.Commit(ctx); err != nil {
		return fmt.Errorf("commit tx: %w", err)
	}
	return nil
}

// closePlan locks the plan and ends it at the latest of now, just after its
// last recorded dose, and its start. It returns the boundary, the latest of
// now and just after the last recorded dose, where a replacement may begin.
// Recording a dose takes the same lock.
func closePlan(ctx context.Context, q *store.Queries, a HealthActor, id uuid.UUID, now time.Time) (time.Time, error) {
	plan, err := q.GetMedicationPlanForUpdate(ctx, store.GetMedicationPlanForUpdateParams{
		ID: id, WorkspaceID: a.WorkspaceID, RecipientID: a.RecipientID,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return time.Time{}, ErrMedicationPlanNotFound
	}
	if err != nil {
		return time.Time{}, fmt.Errorf("lock medication plan: %w", err)
	}
	if plan.EffectiveUntil.Valid {
		return time.Time{}, ErrMedicationPlanClosed
	}
	boundary := now
	last, err := q.LastRecordedDueAt(ctx, id)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
	case err != nil:
		return time.Time{}, fmt.Errorf("last recorded dose: %w", err)
	default:
		boundary = laterOf(boundary, last.Time.Add(planCloseGap))
	}
	if _, err := q.CloseMedicationPlan(ctx, store.CloseMedicationPlanParams{
		EffectiveUntil: pgtype.Timestamptz{Time: laterOf(boundary, plan.EffectiveFrom.Time), Valid: true}, ID: id,
	}); err != nil {
		return time.Time{}, fmt.Errorf("close medication plan: %w", err)
	}
	return boundary, nil
}

func createPlan(ctx context.Context, q store.Querier, a HealthActor, in MedicationPlanInput, from time.Time, replaces uuid.UUID) (store.MedicationPlan, error) {
	times := make([]pgtype.Time, 0, len(in.Times))
	for _, t := range in.Times {
		h, m, err := parseHHMM(t)
		if err != nil {
			return store.MedicationPlan{}, fmt.Errorf("create medication plan: %w", err)
		}
		times = append(times, pgtype.Time{Microseconds: (int64(h)*60 + int64(m)) * int64(time.Minute/time.Microsecond), Valid: true})
	}
	weekdays := make([]int16, 0, len(in.Weekdays))
	for _, d := range in.Weekdays {
		weekdays = append(weekdays, int16(d))
	}
	var endsOn pgtype.Date
	if in.EndsOn != "" {
		d, err := time.Parse(dayLayout, in.EndsOn)
		if err != nil {
			return store.MedicationPlan{}, fmt.Errorf("create medication plan: ends_on: %w", err)
		}
		endsOn = pgtype.Date{Time: d, Valid: true}
	}
	row, err := q.CreateMedicationPlan(ctx, store.CreateMedicationPlanParams{
		WorkspaceID:     a.WorkspaceID,
		RecipientID:     a.RecipientID,
		Name:            in.Name,
		DoseText:        in.DoseText,
		MealInstruction: optionalText(in.MealInstruction),
		Note:            optionalText(in.Note),
		Times:           times,
		Weekdays:        weekdays,
		EffectiveFrom:   pgtype.Timestamptz{Time: from, Valid: true},
		EndsOn:          endsOn,
		ReplacesID:      pgtype.UUID{Bytes: replaces, Valid: replaces != uuid.Nil},
		CreatedBy:       pgtype.UUID{Bytes: a.UserID, Valid: a.UserID != uuid.Nil},
	})
	if err != nil {
		return store.MedicationPlan{}, fmt.Errorf("create medication plan: %w", err)
	}
	return row, nil
}

// PauseMedicationPlansForArchive closes the recipient's open plans when the
// recipient is archived. Call it in the archiving transaction.
func PauseMedicationPlansForArchive(ctx context.Context, q store.Querier, workspaceID, recipientID uuid.UUID, now time.Time) error {
	if err := q.PauseMedicationPlansForArchive(ctx, store.PauseMedicationPlansForArchiveParams{
		NowAt: pgtype.Timestamptz{Time: now, Valid: true}, WorkspaceID: workspaceID, RecipientID: recipientID,
	}); err != nil {
		return fmt.Errorf("pause medication plans: %w", err)
	}
	return nil
}

// ResumeMedicationPlansAfterRestore continues each paused plan from now, or
// from where it closed if that is later (just after a dose recorded early),
// so no dose is due for the archived period and none is offered twice. A plan whose last day passed during
// the archive stays ended. Call it in the restoring transaction.
func ResumeMedicationPlansAfterRestore(ctx context.Context, q store.Querier, workspaceID, recipientID uuid.UUID, now time.Time, loc *time.Location) error {
	paused, err := q.ListPausedMedicationPlans(ctx, store.ListPausedMedicationPlansParams{WorkspaceID: workspaceID, RecipientID: recipientID})
	if err != nil {
		return fmt.Errorf("list paused medication plans: %w", err)
	}
	today := LocalDay(now, loc)
	for _, p := range paused {
		if p.EndsOn.Valid && p.EndsOn.Time.Format(dayLayout) < today {
			continue
		}
		_, err := q.CreateMedicationPlan(ctx, store.CreateMedicationPlanParams{
			WorkspaceID:     p.WorkspaceID,
			RecipientID:     p.RecipientID,
			Name:            p.Name,
			DoseText:        p.DoseText,
			MealInstruction: p.MealInstruction,
			Note:            p.Note,
			Times:           p.Times,
			Weekdays:        p.Weekdays,
			EffectiveFrom:   pgtype.Timestamptz{Time: laterOf(now, p.EffectiveUntil.Time), Valid: true},
			EndsOn:          p.EndsOn,
			ReplacesID:      pgtype.UUID{Bytes: p.ID, Valid: true},
			CreatedBy:       p.CreatedBy,
		})
		if err != nil {
			return fmt.Errorf("resume medication plan: %w", err)
		}
	}
	return nil
}

func toMedicationPlan(r store.MedicationPlan, now time.Time, loc *time.Location) MedicationPlan {
	times := make([]string, 0, len(r.Times))
	for _, t := range r.Times {
		times = append(times, formatPlanTime(t))
	}
	weekdays := make([]int, 0, len(r.Weekdays))
	for _, d := range r.Weekdays {
		weekdays = append(weekdays, int(d))
	}
	p := MedicationPlan{
		ID: r.ID,
		MedicationPlanInput: MedicationPlanInput{
			Name:            r.Name,
			DoseText:        r.DoseText,
			MealInstruction: r.MealInstruction.String,
			Note:            r.Note.String,
			Times:           times,
			Weekdays:        weekdays,
			StartOn:         LocalDay(r.EffectiveFrom.Time, loc),
		},
	}
	if r.EndsOn.Valid {
		p.EndsOn = r.EndsOn.Time.Format(dayLayout)
	}
	if r.EffectiveUntil.Valid {
		p.StoppedOn = LocalDay(r.EffectiveUntil.Time, loc)
	}
	today := LocalDay(now, loc)
	ended := p.EndsOn != "" && p.EndsOn < today
	switch {
	// A plan whose last day passed while it was paused has ended; the restore
	// does not resume it, so "paused" would outlive the archive.
	case r.PausedByArchive && r.EffectiveUntil.Valid && !ended:
		p.Status = PlanStatusPaused
	case r.EffectiveUntil.Valid && !r.PausedByArchive:
		p.Status = PlanStatusStopped
	case ended:
		p.Status = PlanStatusEnded
	case r.EffectiveFrom.Time.After(now):
		p.Status = PlanStatusScheduled
	default:
		p.Status = PlanStatusActive
	}
	return p
}

// planWindow is the scheduling view of a stored plan.
func planWindow(r store.MedicationPlan) PlanWindow {
	w := PlanWindow{PlanID: r.ID, EffectiveFrom: r.EffectiveFrom.Time}
	for _, t := range r.Times {
		w.Times = append(w.Times, formatPlanTime(t))
	}
	for _, d := range r.Weekdays {
		w.Weekdays = append(w.Weekdays, int(d))
	}
	if r.EffectiveUntil.Valid {
		until := r.EffectiveUntil.Time
		w.EffectiveUntil = &until
	}
	if r.EndsOn.Valid {
		d := civilOf(r.EndsOn.Time)
		w.EndsOn = &d
	}
	return w
}

func formatPlanTime(t pgtype.Time) string {
	minutes := t.Microseconds / int64(time.Minute/time.Microsecond)
	return fmt.Sprintf("%02d:%02d", minutes/60, minutes%60)
}

// dayStart is local midnight of a validated "YYYY-MM-DD" day.
func dayStart(day string, loc *time.Location) time.Time {
	start, _, err := LocalDayBounds(day, loc)
	if err != nil {
		return time.Time{} // validated by the caller; zero never wins laterOf
	}
	return start
}

func laterOf(a, b time.Time) time.Time {
	if b.After(a) {
		return b
	}
	return a
}

// MedicationSummary is the medication part of the health tab overview.
type MedicationSummary struct {
	ActivePlans   int `json:"active_plans"`
	DosesToday    int `json:"doses_today"`
	RecordedToday int `json:"recorded_today"`
}

func (s *HealthService) medicationSummary(ctx context.Context, a HealthActor) (MedicationSummary, error) {
	loc, err := LoadWorkspaceLocation(ctx, s.Queries, a.WorkspaceID)
	if err != nil {
		return MedicationSummary{}, err
	}
	now := s.now()
	plans, err := s.listPlans(ctx, s.Queries, a, loc)
	if err != nil {
		return MedicationSummary{}, err
	}
	var sum MedicationSummary
	for _, p := range plans {
		if p.Status == PlanStatusActive {
			sum.ActivePlans++
		}
	}
	from, to, err := LocalDayBounds(LocalDay(now, loc), loc)
	if err != nil {
		return MedicationSummary{}, err
	}
	rows, err := s.Queries.ListMedicationPlansOverlapping(ctx, store.ListMedicationPlansOverlappingParams{
		WorkspaceID: a.WorkspaceID, RecipientID: a.RecipientID,
		FromAt: pgtype.Timestamptz{Time: from, Valid: true}, ToAt: pgtype.Timestamptz{Time: to, Valid: true},
	})
	if err != nil {
		return MedicationSummary{}, fmt.Errorf("list medication plans for today: %w", err)
	}
	windows := make([]PlanWindow, 0, len(rows))
	for _, r := range rows {
		windows = append(windows, planWindow(r))
	}
	sum.DosesToday = len(DueDoses(windows, from, to, loc))
	doses, err := s.Queries.ListMedicationDoses(ctx, store.ListMedicationDosesParams{
		WorkspaceID: a.WorkspaceID, RecipientID: a.RecipientID,
		FromAt: pgtype.Timestamptz{Time: from, Valid: true}, ToAt: pgtype.Timestamptz{Time: to, Valid: true},
	})
	if err != nil {
		return MedicationSummary{}, fmt.Errorf("list medication doses for today: %w", err)
	}
	for _, d := range doses {
		if d.Status != string(domain.MedicationStatusUnrecorded) {
			sum.RecordedToday++
		}
	}
	return sum, nil
}
