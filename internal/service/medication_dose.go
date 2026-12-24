package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/sicecep/carelog/internal/domain"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// Today's doses and recording them (PRD §6.12 HRC-002, RFC §21.7).

// DoseStatusOpen is a dose nobody has recorded yet.
const DoseStatusOpen = "open"

// ErrDoseAlreadyRecorded matches every DoseAlreadyRecordedError.
var ErrDoseAlreadyRecorded error = healthError{"dose_already_recorded", "This dose was already recorded.", 409}

// DoseAlreadyRecordedError says who recorded the dose first, for "Sudah
// dicatat {nama}, {jam}".
type DoseAlreadyRecordedError struct {
	RecordedByName string
	RecordedAt     time.Time
}

func (e DoseAlreadyRecordedError) Error() string        { return ErrDoseAlreadyRecorded.Error() }
func (e DoseAlreadyRecordedError) Is(target error) bool { return target == ErrDoseAlreadyRecorded }
func (DoseAlreadyRecordedError) Code() string           { return "dose_already_recorded" }
func (DoseAlreadyRecordedError) Message() string        { return "This dose was already recorded." }
func (DoseAlreadyRecordedError) Status() int            { return 409 }

// Details goes into the error response for the client to word the message.
func (e DoseAlreadyRecordedError) Details() map[string]any {
	return map[string]any{"recorded_by_name": e.RecordedByName, "recorded_at": e.RecordedAt}
}

func errDoseOutsideWindow() error {
	return ErrValidation{Errors: []RecipientError{{Field: "due_at", Message: "this dose cannot be recorded now"}}}
}

// DoseRecorder is who recorded a dose.
type DoseRecorder struct {
	ID   uuid.UUID `json:"id"`
	Name string    `json:"name"`
}

// DoseView is one scheduled dose with what happened to it.
type DoseView struct {
	PlanID          uuid.UUID     `json:"plan_id"`
	Name            string        `json:"name"`
	DoseText        string        `json:"dose_text"`
	MealInstruction string        `json:"meal_instruction"`
	DueAt           time.Time     `json:"due_at"`
	Status          string        `json:"status"`     // "open", or a MedicationStatus
	Overdue         bool          `json:"overdue"`    // open, more than DoseUnrecordedAfter past due
	Recordable      bool          `json:"recordable"` // inside the recording window, not recorded
	EntryID         *uuid.UUID    `json:"entry_id"`
	RecordedBy      *DoseRecorder `json:"recorded_by"`
	RecordedAt      *time.Time    `json:"recorded_at"`
	Note            string        `json:"note"`
}

// RecordDoseInput records what happened to one dose.
type RecordDoseInput struct {
	PlanID uuid.UUID `json:"plan_id"`
	DueAt  time.Time `json:"due_at"`
	Status string    `json:"status"`
	Note   string    `json:"note"`
}

// doseState is a dose's status and flags at now. recorded is the stored
// status, "" when there is no row.
func doseState(due, now time.Time, recorded string) (status string, overdue, recordable bool) {
	inWindow := !now.Before(due.Add(-domain.DoseEarly)) && !now.After(due.Add(domain.DoseLate))
	switch recorded {
	case "":
		return DoseStatusOpen, now.After(due.Add(domain.DoseUnrecordedAfter)), inWindow
	case string(domain.MedicationStatusUnrecorded):
		return recorded, false, inWindow
	default:
		return recorded, false, false
	}
}

// Doses lists the doses due on day ("" = today in the workspace). Today
// includes doses from the night before that are still recordable. Owners see
// up to DoseHistoryDays back; caregivers see today.
func (s *HealthService) Doses(ctx context.Context, a HealthActor, day string) ([]DoseView, error) {
	if !CanAccessHealth(a.Role, HealthSectionMedication, false) {
		return nil, ErrHealthForbidden
	}
	if _, err := requireRecipient(ctx, s.Queries, a, false); err != nil {
		return nil, err
	}
	// No schedule on a plan without health records: Hari Ini and the
	// Kesehatan tab show no doses, never an error.
	allowed, err := s.healthRecordsAllowed(ctx, a.WorkspaceID)
	if err != nil {
		return nil, err
	}
	if !allowed {
		return []DoseView{}, nil
	}
	loc, err := LoadWorkspaceLocation(ctx, s.Queries, a.WorkspaceID)
	if err != nil {
		return nil, err
	}
	now := s.now()
	today := LocalDay(now, loc)
	if day == "" {
		day = today
	}
	if err := checkDoseDay(day, today, a.Role); err != nil {
		return nil, err
	}
	from, to, err := LocalDayBounds(day, loc)
	if err != nil {
		return nil, err
	}
	if day == today {
		// Today also lists last night's doses that can still be recorded,
		// so a caregiver at 00.10 reaches the 23.30 dose.
		from = earlierOf(from, now.Add(-domain.DoseLate))
	}
	tsFrom, tsTo := pgtype.Timestamptz{Time: from, Valid: true}, pgtype.Timestamptz{Time: to, Valid: true}
	plans, err := s.Queries.ListMedicationPlansOverlapping(ctx, store.ListMedicationPlansOverlappingParams{
		WorkspaceID: a.WorkspaceID, RecipientID: a.RecipientID, FromAt: tsFrom, ToAt: tsTo,
	})
	if err != nil {
		return nil, fmt.Errorf("list medication plans: %w", err)
	}
	rows, err := s.Queries.ListMedicationDoses(ctx, store.ListMedicationDosesParams{
		WorkspaceID: a.WorkspaceID, RecipientID: a.RecipientID, FromAt: tsFrom, ToAt: tsTo,
	})
	if err != nil {
		return nil, fmt.Errorf("list medication doses: %w", err)
	}
	return buildDoseViews(plans, rows, from, to, now, loc), nil
}

func checkDoseDay(day, today string, role domain.Role) error {
	bad := func(msg string) error {
		return ErrValidation{Errors: []RecipientError{{Field: "date", Message: msg}}}
	}
	d, err := time.Parse(dayLayout, day)
	if err != nil {
		return bad("must be a date, YYYY-MM-DD")
	}
	t, err := time.Parse(dayLayout, today)
	if err != nil {
		return fmt.Errorf("parse today: %w", err)
	}
	switch {
	case d.After(t):
		return bad("must not be in the future")
	case role != domain.RoleOwner && !d.Equal(t):
		return bad("only today's doses are available")
	case d.Before(t.AddDate(0, 0, -domain.DoseHistoryDays)):
		return bad(fmt.Sprintf("at most %d days back", domain.DoseHistoryDays))
	}
	return nil
}

type doseKey struct {
	plan uuid.UUID
	due  int64
}

func buildDoseViews(plans []store.MedicationPlan, rows []store.ListMedicationDosesRow, from, to, now time.Time, loc *time.Location) []DoseView {
	byPlan := make(map[uuid.UUID]store.MedicationPlan, len(plans))
	windows := make([]PlanWindow, 0, len(plans))
	for _, p := range plans {
		byPlan[p.ID] = p
		windows = append(windows, planWindow(p))
	}
	recorded := make(map[doseKey]store.ListMedicationDosesRow, len(rows))
	for _, r := range rows {
		recorded[doseKey{r.PlanID, r.DueAt.Time.UnixMicro()}] = r
	}
	due := DueDoses(windows, from, to, loc)
	out := make([]DoseView, 0, len(due))
	for _, d := range due {
		p := byPlan[d.PlanID]
		v := DoseView{
			PlanID: p.ID, Name: p.Name, DoseText: p.DoseText, MealInstruction: p.MealInstruction.String, DueAt: d.DueAt,
		}
		r, ok := recorded[doseKey{d.PlanID, d.DueAt.UnixMicro()}]
		var stored string
		if ok {
			stored = r.Status
			fillRecorded(&v, r.EntryID, r.RecordedBy, r.RecorderName, r.RecordedAt, r.Note)
		}
		v.Status, v.Overdue, v.Recordable = doseState(d.DueAt, now, stored)
		out = append(out, v)
	}
	sort.SliceStable(out, func(i, j int) bool {
		if !out[i].DueAt.Equal(out[j].DueAt) {
			return out[i].DueAt.Before(out[j].DueAt)
		}
		return out[i].Name < out[j].Name
	})
	return out
}

func fillRecorded(v *DoseView, entryID, recordedBy pgtype.UUID, name string, at pgtype.Timestamptz, note string) {
	if entryID.Valid {
		id := uuid.UUID(entryID.Bytes)
		v.EntryID = &id
	}
	if recordedBy.Valid {
		v.RecordedBy = &DoseRecorder{ID: recordedBy.Bytes, Name: name}
	}
	if at.Valid {
		t := at.Time
		v.RecordedAt = &t
	}
	v.Note = note
}

// RecordDose writes the timeline entry and the dose in one transaction, under
// the plan's lock, so a plan edit cannot slip between them. No consent check:
// recording is care work, not health record keeping (RFC §21.5).
func (s *HealthService) RecordDose(ctx context.Context, a HealthActor, in RecordDoseInput) (DoseView, error) {
	if !CanRecordDose(a.Role) {
		return DoseView{}, ErrHealthForbidden
	}
	if err := s.requireHealthRecords(ctx, a); err != nil {
		return DoseView{}, err
	}
	recipient, err := requireRecipient(ctx, s.Queries, a, true)
	if err != nil {
		return DoseView{}, err
	}
	in.Note = strings.TrimSpace(in.Note)
	if errs := validateRecordDose(in); len(errs) > 0 {
		return DoseView{}, ErrValidation{Errors: errs}
	}
	loc, err := LoadWorkspaceLocation(ctx, s.Queries, a.WorkspaceID)
	if err != nil {
		return DoseView{}, err
	}
	now := s.now()
	var out DoseView
	err = s.inTx(ctx, func(q *store.Queries) error {
		var err error
		out, err = recordDoseTx(ctx, q, a, recipient.FullName, in, now, loc)
		return err
	})
	return out, err
}

func validateRecordDose(in RecordDoseInput) []RecipientError {
	var errs []RecipientError
	if !domain.IsRecordableMedicationStatus(in.Status) {
		errs = append(errs, RecipientError{Field: "status", Message: "must be given, refused or skipped"})
	}
	switch {
	case strings.ContainsRune(in.Note, 0):
		errs = append(errs, RecipientError{Field: "note", Message: "must not contain NUL characters"})
	case tooLong(in.Note, domain.DoseNoteMax):
		errs = append(errs, RecipientError{Field: "note", Message: fmt.Sprintf("must be at most %d characters", domain.DoseNoteMax)})
	}
	if in.DueAt.IsZero() {
		errs = append(errs, RecipientError{Field: "due_at", Message: "is required"})
	}
	return errs
}

func recordDoseTx(ctx context.Context, q *store.Queries, a HealthActor, recipientName string, in RecordDoseInput, now time.Time, loc *time.Location) (DoseView, error) {
	plan, err := q.GetMedicationPlanForUpdate(ctx, store.GetMedicationPlanForUpdateParams{
		ID: in.PlanID, WorkspaceID: a.WorkspaceID, RecipientID: a.RecipientID,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return DoseView{}, ErrMedicationPlanNotFound
	}
	if err != nil {
		return DoseView{}, fmt.Errorf("lock medication plan: %w", err)
	}
	if !IsDueDose(planWindow(plan), in.DueAt, loc) {
		return DoseView{}, errDoseOutsideWindow()
	}
	if _, _, recordable := doseState(in.DueAt, now, ""); !recordable {
		return DoseView{}, errDoseOutsideWindow()
	}

	role := domain.ContributorRoleCaregiver
	if a.Role == domain.RoleOwner {
		role = domain.ContributorRoleOwner
	}
	var date pgtype.Date
	if err := date.Scan(LocalDay(now, loc)); err != nil {
		return DoseView{}, fmt.Errorf("parse date: %w", err)
	}
	report, err := GetOrCreateReportForDate(ctx, q, a.WorkspaceID, a.RecipientID, a.UserID, role, domain.ReportTypeDetailed, date)
	if err != nil {
		return DoseView{}, err
	}
	payload, err := json.Marshal(map[string]any{
		"plan_id": plan.ID, "name": plan.Name, "dose": plan.DoseText, "due_at": in.DueAt.UTC(), "status": in.Status,
	})
	if err != nil {
		return DoseView{}, fmt.Errorf("encode dose entry: %w", err)
	}
	entry, err := q.CreateReportEntry(ctx, store.CreateReportEntryParams{
		ReportID:    report.ID,
		Category:    string(domain.LogCategoryMedication),
		Subcategory: pgtype.Text{String: string(domain.SubcategoryMedCustom), Valid: true},
		ValueText:   optionalText(in.Note),
		ValueJson:   payload,
		PhotoUrls:   []string{},
		OccurredAt:  pgtype.Timestamptz{Time: now, Valid: true},
	})
	if err != nil {
		return DoseView{}, fmt.Errorf("create dose entry: %w", err)
	}

	dueAt := pgtype.Timestamptz{Time: in.DueAt, Valid: true}
	_, err = q.RecordMedicationDose(ctx, store.RecordMedicationDoseParams{
		WorkspaceID: a.WorkspaceID, RecipientID: a.RecipientID, PlanID: plan.ID, DueAt: dueAt,
		Status:     in.Status,
		EntryID:    pgtype.UUID{Bytes: entry.ID, Valid: true},
		RecordedBy: pgtype.UUID{Bytes: a.UserID, Valid: true},
	})
	recordedFirst := !errors.Is(err, pgx.ErrNoRows)
	if err != nil && recordedFirst {
		return DoseView{}, fmt.Errorf("record dose: %w", err)
	}
	row, err := q.GetMedicationDose(ctx, store.GetMedicationDoseParams{PlanID: plan.ID, DueAt: dueAt})
	if err != nil {
		return DoseView{}, fmt.Errorf("get dose: %w", err)
	}
	if !recordedFirst {
		// The caller rolls back, which removes the entry written above.
		return DoseView{}, DoseAlreadyRecordedError{RecordedByName: row.RecorderName, RecordedAt: row.RecordedAt.Time}
	}
	if in.Status != string(domain.MedicationStatusGiven) {
		// The owners hear about a dose that was not given; whoever recorded
		// it already knows.
		if err := notifyOwners(ctx, q, plan, recipientName, in.DueAt, loc, domain.NotificationMedicationNotGiven, a.UserID); err != nil {
			return DoseView{}, err
		}
	}
	v := DoseView{
		PlanID: plan.ID, Name: plan.Name, DoseText: plan.DoseText, MealInstruction: plan.MealInstruction.String, DueAt: in.DueAt,
	}
	fillRecorded(&v, row.EntryID, row.RecordedBy, row.RecorderName, row.RecordedAt, row.Note)
	v.Status, v.Overdue, v.Recordable = doseState(in.DueAt, now, row.Status)
	return v, nil
}

func earlierOf(a, b time.Time) time.Time {
	if b.Before(a) {
		return b
	}
	return a
}
