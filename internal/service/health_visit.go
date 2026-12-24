package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/sicecep/carelog/internal/domain"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// Doctor visits (PRD §6.12 HRC-004): the owner's alone. Dates stay plain for
// sorting and the check-up reminder; everything else is encrypted.

var (
	// ErrVisitNotFound is an unknown visit ID, or one from another recipient.
	ErrVisitNotFound error = healthError{"not_found", "Visit not found.", 404}
	// ErrHealthVisitsUnreadable: a visit failed to decrypt. The list fails
	// whole rather than hide a visit.
	ErrHealthVisitsUnreadable error = healthError{"health_visits_unreadable", "Doctor visits cannot be read right now.", 500}
	errVisitLimit                   = ErrValidation{Errors: []RecipientError{{Field: "visits", Message: fmt.Sprintf("at most %d visits", domain.MaxVisits)}}}
)

// VisitInput is a doctor visit as the client sends it.
type VisitInput struct {
	VisitedOn   string `json:"visited_on"`    // "YYYY-MM-DD"
	NextVisitOn string `json:"next_visit_on"` // "" = none
	Reason      string `json:"reason"`
	Doctor      string `json:"doctor"`
	Result      string `json:"result"` // "Kata dokter"
	Advice      string `json:"advice"`
}

// Visit is a stored visit with its photos.
type Visit struct {
	ID uuid.UUID `json:"id"`
	VisitInput
	Files     []HealthFile `json:"files"`
	UpdatedAt time.Time    `json:"updated_at"`
}

// VisitSummary is the visits row of the health tab (owner only).
type VisitSummary struct {
	Count         int64  `json:"count"`
	NextCheckupOn string `json:"next_checkup_on"` // "" = none ahead
}

// visitDetails is the encrypted part of a visit.
type visitDetails struct {
	Reason string `json:"reason"`
	Doctor string `json:"doctor"`
	Result string `json:"result"`
	Advice string `json:"advice"`
}

func visitAAD(id, recipientID uuid.UUID) string {
	return "health_visits:" + id.String() + ":" + recipientID.String()
}

// validateVisitInput trims in place and checks the HRC-004 fields. today and
// the dates are workspace-local "YYYY-MM-DD".
func validateVisitInput(in *VisitInput, dob *time.Time, today string) []RecipientError {
	for _, s := range []*string{&in.VisitedOn, &in.NextVisitOn, &in.Reason, &in.Doctor, &in.Result, &in.Advice} {
		*s = strings.TrimSpace(*s)
	}
	var errs []RecipientError
	add := func(field, msg string) { errs = append(errs, RecipientError{Field: field, Message: msg}) }

	if in.Reason == "" {
		add("reason", "required")
	}
	for _, f := range []struct {
		field, value string
		max          int
	}{
		{"reason", in.Reason, domain.VisitReasonMax},
		{"doctor", in.Doctor, domain.HealthNameMax},
		{"result", in.Result, domain.VisitTextMax},
		{"advice", in.Advice, domain.VisitTextMax},
	} {
		if tooLong(f.value, f.max) {
			add(f.field, fmt.Sprintf("must be at most %d characters", f.max))
		}
		if strings.ContainsRune(f.value, 0) {
			add(f.field, "contains an invalid character")
		}
	}

	visited, visitErr := time.Parse(dayLayout, in.VisitedOn)
	switch {
	case visitErr != nil:
		add("visited_on", "must be a date (YYYY-MM-DD)")
	case in.VisitedOn > today:
		add("visited_on", "cannot be in the future")
	case dob != nil && visited.Before(*dob):
		add("visited_on", "cannot be before the date of birth")
	}
	if in.NextVisitOn != "" {
		if _, err := time.Parse(dayLayout, in.NextVisitOn); err != nil {
			add("next_visit_on", "must be a date (YYYY-MM-DD)")
		} else if visitErr == nil && in.NextVisitOn <= in.VisitedOn {
			add("next_visit_on", "must be after the visit")
		}
	}
	return errs
}

// Visits lists the recipient's visits, newest first, with signed photo URLs.
func (s *HealthService) Visits(ctx context.Context, a HealthActor) ([]Visit, error) {
	if err := s.checkAccess(ctx, a, HealthSectionVisits, false); err != nil {
		return nil, err
	}
	rows, err := s.Queries.ListHealthVisits(ctx, store.ListHealthVisitsParams{RecipientID: a.RecipientID, WorkspaceID: a.WorkspaceID})
	if err != nil {
		return nil, fmt.Errorf("list visits: %w", err)
	}
	out := make([]Visit, 0, len(rows))
	ids := make([]uuid.UUID, 0, len(rows))
	for _, r := range rows {
		v, err := s.openVisit(r)
		if err != nil {
			return nil, err
		}
		out = append(out, v)
		ids = append(ids, r.ID)
	}
	files, err := s.visitFiles(ctx, ids)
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

// AddVisit records a visit.
func (s *HealthService) AddVisit(ctx context.Context, a HealthActor, in VisitInput) (Visit, error) {
	if err := s.prepareVisitWrite(ctx, a, &in); err != nil {
		return Visit{}, err
	}
	n, err := s.Queries.CountHealthVisits(ctx, store.CountHealthVisitsParams{RecipientID: a.RecipientID, WorkspaceID: a.WorkspaceID})
	if err != nil {
		return Visit{}, fmt.Errorf("count visits: %w", err)
	}
	if n >= domain.MaxVisits {
		return Visit{}, errVisitLimit
	}
	id := uuid.New()
	enc, err := s.sealVisit(id, a, in)
	if err != nil {
		return Visit{}, err
	}
	row, err := s.Queries.CreateHealthVisit(ctx, store.CreateHealthVisitParams{
		ID: id, WorkspaceID: a.WorkspaceID, RecipientID: a.RecipientID,
		VisitedOn: mustDate(in.VisitedOn), NextVisitOn: optionalDate(in.NextVisitOn), DetailsEnc: enc,
		CreatedBy: pgtype.UUID{Bytes: a.UserID, Valid: true},
	})
	if err != nil {
		return Visit{}, fmt.Errorf("create visit: %w", err)
	}
	return s.openVisit(row)
}

// UpdateVisit replaces a visit's fields. Last write wins.
func (s *HealthService) UpdateVisit(ctx context.Context, a HealthActor, id uuid.UUID, in VisitInput) (Visit, error) {
	if err := s.prepareVisitWrite(ctx, a, &in); err != nil {
		return Visit{}, err
	}
	enc, err := s.sealVisit(id, a, in)
	if err != nil {
		return Visit{}, err
	}
	row, err := s.Queries.UpdateHealthVisit(ctx, store.UpdateHealthVisitParams{
		VisitedOn: mustDate(in.VisitedOn), NextVisitOn: optionalDate(in.NextVisitOn), DetailsEnc: enc,
		ID: id, WorkspaceID: a.WorkspaceID, RecipientID: a.RecipientID,
	})
	if errors.Is(err, pgx.ErrNoRows) {
		return Visit{}, ErrVisitNotFound
	}
	if err != nil {
		return Visit{}, fmt.Errorf("update visit %s: %w", id, err)
	}
	v, err := s.openVisit(row)
	if err != nil {
		return Visit{}, err
	}
	files, err := s.visitFiles(ctx, []uuid.UUID{id})
	if err != nil {
		return Visit{}, err
	}
	if f, ok := files[id]; ok {
		v.Files = f
	}
	return v, nil
}

// DeleteVisit removes a visit and its photos.
func (s *HealthService) DeleteVisit(ctx context.Context, a HealthActor, id uuid.UUID) error {
	if !CanAccessHealth(a.Role, HealthSectionVisits, true) {
		return ErrHealthForbidden
	}
	if err := s.requireHealthRecords(ctx, a); err != nil {
		return err
	}
	if _, err := requireRecipient(ctx, s.Queries, a, true); err != nil {
		return err
	}
	return s.inTx(ctx, func(q *store.Queries) error {
		if err := lockParent(ctx, q, a, FileParent{VisitID: id}); err != nil {
			return err
		}
		ids, err := q.ListProviderFileIDsForVisit(ctx, optionalUUID(id))
		if err != nil {
			return fmt.Errorf("list files of visit %s: %w", id, err)
		}
		if err := queueFiles(ctx, q, a.WorkspaceID, ids); err != nil {
			return err
		}
		n, err := q.DeleteHealthVisit(ctx, store.DeleteHealthVisitParams{ID: id, RecipientID: a.RecipientID, WorkspaceID: a.WorkspaceID})
		if err != nil {
			return fmt.Errorf("delete visit %s: %w", id, err)
		}
		if n == 0 {
			return ErrVisitNotFound
		}
		return nil
	})
}

// prepareVisitWrite runs the write checks in order: role, cipher, active
// recipient, consent, input. It trims in place.
func (s *HealthService) prepareVisitWrite(ctx context.Context, a HealthActor, in *VisitInput) error {
	if !CanAccessHealth(a.Role, HealthSectionVisits, true) {
		return ErrHealthForbidden
	}
	if err := s.requireHealthRecords(ctx, a); err != nil {
		return err
	}
	if s.Cipher == nil {
		return ErrHealthUnavailable
	}
	recipient, err := requireRecipient(ctx, s.Queries, a, true)
	if err != nil {
		return err
	}
	if err := requireConsent(ctx, s.Queries, a); err != nil {
		return err
	}
	loc, err := LoadWorkspaceLocation(ctx, s.Queries, a.WorkspaceID)
	if err != nil {
		return err
	}
	var dob *time.Time
	if recipient.DateOfBirth.Valid {
		dob = &recipient.DateOfBirth.Time
	}
	if errs := validateVisitInput(in, dob, LocalDay(s.now(), loc)); len(errs) > 0 {
		return ErrValidation{Errors: errs}
	}
	return nil
}

func (s *HealthService) sealVisit(id uuid.UUID, a HealthActor, in VisitInput) ([]byte, error) {
	plain, err := json.Marshal(visitDetails{Reason: in.Reason, Doctor: in.Doctor, Result: in.Result, Advice: in.Advice})
	if err != nil {
		return nil, fmt.Errorf("encode visit %s: %w", id, err)
	}
	enc, err := s.Cipher.Seal(plain, visitAAD(id, a.RecipientID))
	if err != nil {
		return nil, fmt.Errorf("seal visit %s: %w", id, err)
	}
	return enc, nil
}

func (s *HealthService) openVisit(r store.HealthVisit) (Visit, error) {
	plain, err := s.Cipher.Open(r.DetailsEnc, visitAAD(r.ID, r.RecipientID))
	if err != nil {
		slog.Error("health visit cannot be decrypted", "visit_id", r.ID)
		return Visit{}, ErrHealthVisitsUnreadable
	}
	var d visitDetails
	if err := json.Unmarshal(plain, &d); err != nil {
		// Not wrapped or logged: a JSON error can quote the decrypted values.
		slog.Error("health visit cannot be decoded", "visit_id", r.ID)
		return Visit{}, ErrHealthVisitsUnreadable
	}
	v := Visit{
		ID: r.ID,
		VisitInput: VisitInput{
			VisitedOn: r.VisitedOn.Time.Format(dayLayout),
			Reason:    d.Reason, Doctor: d.Doctor, Result: d.Result, Advice: d.Advice,
		},
		Files:     []HealthFile{},
		UpdatedAt: r.UpdatedAt.Time,
	}
	if r.NextVisitOn.Valid {
		v.NextVisitOn = r.NextVisitOn.Time.Format(dayLayout)
	}
	return v, nil
}

// visitSummary is the overview's visits row for the owner.
func (s *HealthService) visitSummary(ctx context.Context, a HealthActor) (*VisitSummary, error) {
	n, err := s.Queries.CountHealthVisits(ctx, store.CountHealthVisitsParams{RecipientID: a.RecipientID, WorkspaceID: a.WorkspaceID})
	if err != nil {
		return nil, fmt.Errorf("count visits: %w", err)
	}
	loc, err := LoadWorkspaceLocation(ctx, s.Queries, a.WorkspaceID)
	if err != nil {
		return nil, err
	}
	next, err := s.Queries.NextHealthVisitOn(ctx, store.NextHealthVisitOnParams{
		RecipientID: a.RecipientID, WorkspaceID: a.WorkspaceID, Today: mustDate(LocalDay(s.now(), loc)),
	})
	if err != nil {
		return nil, fmt.Errorf("next check-up: %w", err)
	}
	sum := &VisitSummary{Count: n}
	if next.Valid {
		sum.NextCheckupOn = next.Time.Format(dayLayout)
	}
	return sum, nil
}

// mustDate converts a validated "YYYY-MM-DD".
func mustDate(day string) pgtype.Date {
	t, err := time.Parse(dayLayout, day)
	return pgtype.Date{Time: t, Valid: err == nil}
}

func optionalDate(day string) pgtype.Date {
	if day == "" {
		return pgtype.Date{}
	}
	return mustDate(day)
}
