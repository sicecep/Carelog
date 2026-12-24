package service

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/sicecep/carelog/internal/domain"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// ErrVaccinationNotFound is an unknown vaccination ID, or one that belongs to
// another recipient.
var ErrVaccinationNotFound error = healthError{"not_found", "Vaccination not found.", 404}

// VaccinationInput is one vaccine history entry as the client sends it.
// GivenOn is a partial date: "2026", "2026-03" or "2026-03-14".
type VaccinationInput struct {
	VaccineName string `json:"vaccine_name"`
	GivenOn     string `json:"given_on"`
	DoseLabel   string `json:"dose_label"`
	Place       string `json:"place"`
	Note        string `json:"note"`
}

// Vaccination is a stored entry. Vaccines are notes only: no schedule, no
// due dates, no reminders (PRD §6.12).
type Vaccination struct {
	ID uuid.UUID `json:"id"`
	VaccinationInput
	// Files are photos of the KIA book or certificate (HRC-003 (6)).
	Files []HealthFile `json:"files"`
}

// Vaccinations lists the history, newest first. No encryption key needed.
func (s *HealthService) Vaccinations(ctx context.Context, a HealthActor) ([]Vaccination, error) {
	if !CanAccessHealth(a.Role, HealthSectionVaccines, false) {
		return nil, ErrHealthForbidden
	}
	if err := s.requireHealthRecords(ctx, a); err != nil {
		return nil, err
	}
	if _, err := requireRecipient(ctx, s.Queries, a, false); err != nil {
		return nil, err
	}
	rows, err := s.Queries.ListVaccinations(ctx, store.ListVaccinationsParams{WorkspaceID: a.WorkspaceID, RecipientID: a.RecipientID})
	if err != nil {
		return nil, fmt.Errorf("list vaccinations: %w", err)
	}
	out := make([]Vaccination, 0, len(rows))
	ids := make([]uuid.UUID, 0, len(rows))
	for _, r := range rows {
		out = append(out, toVaccination(r))
		ids = append(ids, r.ID)
	}
	files, err := s.vaccinationFiles(ctx, ids)
	if err != nil {
		return nil, err
	}
	for i := range out {
		if f := files[out[i].ID]; f != nil {
			out[i].Files = f
		}
	}
	return out, nil
}

// AddVaccination records a vaccine, up to domain.MaxVaccinations each.
func (s *HealthService) AddVaccination(ctx context.Context, a HealthActor, in VaccinationInput) (Vaccination, error) {
	date, err := s.prepareVaccinationWrite(ctx, a, &in)
	if err != nil {
		return Vaccination{}, err
	}
	count, err := s.Queries.CountVaccinations(ctx, store.CountVaccinationsParams{WorkspaceID: a.WorkspaceID, RecipientID: a.RecipientID})
	if err != nil {
		return Vaccination{}, fmt.Errorf("count vaccinations: %w", err)
	}
	if count >= domain.MaxVaccinations {
		return Vaccination{}, ErrValidation{Errors: []RecipientError{{
			Field: "vaccinations", Message: fmt.Sprintf("at most %d vaccinations", domain.MaxVaccinations),
		}}}
	}
	row, err := s.Queries.CreateVaccination(ctx, store.CreateVaccinationParams{
		WorkspaceID:    a.WorkspaceID,
		RecipientID:    a.RecipientID,
		VaccineName:    in.VaccineName,
		GivenOn:        pgtype.Date{Time: date.Start, Valid: true},
		GivenPrecision: string(date.Precision),
		DoseLabel:      optionalText(in.DoseLabel),
		Place:          optionalText(in.Place),
		Note:           optionalText(in.Note),
		CreatedBy:      pgtype.UUID{Bytes: a.UserID, Valid: true},
	})
	if err != nil {
		return Vaccination{}, fmt.Errorf("create vaccination: %w", err)
	}
	return toVaccination(row), nil
}

// UpdateVaccination replaces every field of an entry.
func (s *HealthService) UpdateVaccination(ctx context.Context, a HealthActor, id uuid.UUID, in VaccinationInput) (Vaccination, error) {
	date, err := s.prepareVaccinationWrite(ctx, a, &in)
	if err != nil {
		return Vaccination{}, err
	}
	row, err := s.Queries.UpdateVaccination(ctx, store.UpdateVaccinationParams{
		VaccineName:    in.VaccineName,
		GivenOn:        pgtype.Date{Time: date.Start, Valid: true},
		GivenPrecision: string(date.Precision),
		DoseLabel:      optionalText(in.DoseLabel),
		Place:          optionalText(in.Place),
		Note:           optionalText(in.Note),
		ID:             id,
		WorkspaceID:    a.WorkspaceID,
		RecipientID:    a.RecipientID,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return Vaccination{}, ErrVaccinationNotFound
	}
	if err != nil {
		return Vaccination{}, fmt.Errorf("update vaccination: %w", err)
	}
	v := toVaccination(row)
	files, err := s.vaccinationFiles(ctx, []uuid.UUID{id})
	if err != nil {
		return Vaccination{}, err
	}
	if f, ok := files[id]; ok {
		v.Files = f
	}
	return v, nil
}

// DeleteVaccination removes an entry. It does not need consent: removing
// health data must stay possible even after the consent version changes.
func (s *HealthService) DeleteVaccination(ctx context.Context, a HealthActor, id uuid.UUID) error {
	if !CanAccessHealth(a.Role, HealthSectionVaccines, true) {
		return ErrHealthForbidden
	}
	if err := s.requireHealthRecords(ctx, a); err != nil {
		return err
	}
	if _, err := requireRecipient(ctx, s.Queries, a, true); err != nil {
		return err
	}
	return s.inTx(ctx, func(q *store.Queries) error {
		if err := lockParent(ctx, q, a, FileParent{VaccinationID: id}); err != nil {
			return err
		}
		ids, err := q.ListProviderFileIDsForVaccination(ctx, optionalUUID(id))
		if err != nil {
			return fmt.Errorf("list files of vaccination %s: %w", id, err)
		}
		if err := queueFiles(ctx, q, a.WorkspaceID, ids); err != nil {
			return err
		}
		n, err := q.DeleteVaccination(ctx, store.DeleteVaccinationParams{ID: id, WorkspaceID: a.WorkspaceID, RecipientID: a.RecipientID})
		if err != nil {
			return fmt.Errorf("delete vaccination: %w", err)
		}
		if n == 0 {
			return ErrVaccinationNotFound
		}
		return nil
	})
}

// prepareVaccinationWrite runs the write checks in order (role, recipient,
// consent, input) and returns the parsed date. It trims in place.
func (s *HealthService) prepareVaccinationWrite(ctx context.Context, a HealthActor, in *VaccinationInput) (PartialDate, error) {
	if !CanAccessHealth(a.Role, HealthSectionVaccines, true) {
		return PartialDate{}, ErrHealthForbidden
	}
	if err := s.requireHealthRecords(ctx, a); err != nil {
		return PartialDate{}, err
	}
	recipient, err := requireRecipient(ctx, s.Queries, a, true)
	if err != nil {
		return PartialDate{}, err
	}
	if err := requireConsent(ctx, s.Queries, a); err != nil {
		return PartialDate{}, err
	}
	ws, err := s.Queries.GetWorkspace(ctx, a.WorkspaceID)
	if err != nil {
		return PartialDate{}, fmt.Errorf("get workspace: %w", err)
	}
	var dob *time.Time
	if recipient.DateOfBirth.Valid {
		dob = &recipient.DateOfBirth.Time
	}
	today := workspaceToday(s.now(), workspaceLocation(ws.Timezone))
	date, errs := validateVaccinationInput(in, dob, today)
	if len(errs) > 0 {
		return PartialDate{}, ErrValidation{Errors: errs}
	}
	return date, nil
}

func validateVaccinationInput(in *VaccinationInput, dob *time.Time, today time.Time) (PartialDate, []RecipientError) {
	in.VaccineName = strings.TrimSpace(in.VaccineName)
	in.GivenOn = strings.TrimSpace(in.GivenOn)
	in.DoseLabel = strings.TrimSpace(in.DoseLabel)
	in.Place = strings.TrimSpace(in.Place)
	in.Note = strings.TrimSpace(in.Note)

	var errs []RecipientError
	add := func(field, msg string) { errs = append(errs, RecipientError{Field: field, Message: msg}) }
	if in.VaccineName == "" {
		add("vaccine_name", "required")
	}
	for _, f := range []struct {
		field, value string
		max          int
	}{
		{"vaccine_name", in.VaccineName, domain.HealthNameMax},
		{"dose_label", in.DoseLabel, domain.VaccineDoseLabelMax},
		{"place", in.Place, domain.HealthNameMax},
		{"note", in.Note, domain.VaccineNoteMax},
	} {
		if tooLong(f.value, f.max) {
			add(f.field, fmt.Sprintf("must be at most %d characters", f.max))
		}
		// Postgres TEXT cannot hold NUL; without this it is a 500, not a 400.
		if strings.ContainsRune(f.value, 0) {
			add(f.field, "contains an invalid character")
		}
	}
	date, err := ParsePartialDate(in.GivenOn)
	if err != nil {
		add("given_on", err.Error())
	} else if e := validateGivenOn(date, dob, today); e != nil {
		errs = append(errs, *e)
	}
	return date, errs
}

func (s *HealthService) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

func optionalText(s string) pgtype.Text {
	return pgtype.Text{String: s, Valid: s != ""}
}

func toVaccination(r store.Vaccination) Vaccination {
	date := PartialDate{Start: r.GivenOn.Time, Precision: domain.DatePrecision(r.GivenPrecision)}
	return Vaccination{
		ID: r.ID,
		VaccinationInput: VaccinationInput{
			VaccineName: r.VaccineName,
			GivenOn:     date.String(),
			DoseLabel:   r.DoseLabel.String,
			Place:       r.Place.String,
			Note:        r.Note.String,
		},
		Files: []HealthFile{},
	}
}
