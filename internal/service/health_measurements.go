package service

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/sicecep/carelog/internal/domain"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// Owner-added weight and height with a date (PRD §6.12 HRC-005 (2)). The
// profile's weight_kg / height_cm stay the latest known value (RFC §21.3).

// ErrMeasurementNotFound is a measurement outside this recipient.
var ErrMeasurementNotFound error = healthError{"not_found", "Measurement not found.", 404}

// MeasurementInput is a new weight and/or height. At least one is set.
type MeasurementInput struct {
	MeasuredOn string   `json:"measured_on"`
	WeightKg   *float64 `json:"weight_kg"`
	HeightCm   *float64 `json:"height_cm"`
}

// Measurement is a stored weight and/or height.
type Measurement struct {
	ID            uuid.UUID  `json:"id"`
	MeasuredOn    string     `json:"measured_on"`
	WeightKg      *float64   `json:"weight_kg"`
	HeightCm      *float64   `json:"height_cm"`
	CreatedBy     *uuid.UUID `json:"created_by"`
	CreatedByName string     `json:"created_by_name"`
}

func validateMeasurementInput(in MeasurementInput, dob *time.Time, today time.Time) (time.Time, []RecipientError) {
	var errs []RecipientError
	day, err := time.Parse(time.DateOnly, in.MeasuredOn)
	switch {
	case err != nil:
		errs = append(errs, RecipientError{Field: "measured_on", Message: "must be a date (YYYY-MM-DD)"})
	case day.After(today):
		errs = append(errs, RecipientError{Field: "measured_on", Message: "cannot be in the future"})
	case dob != nil && day.Before(*dob):
		errs = append(errs, RecipientError{Field: "measured_on", Message: "cannot be before the date of birth"})
	}
	if in.WeightKg == nil && in.HeightCm == nil {
		errs = append(errs, RecipientError{Field: "weight_kg", Message: "enter a weight or a height"})
	}
	if in.WeightKg != nil && !domain.RecipientWeight.Contains(*in.WeightKg) {
		errs = append(errs, RecipientError{Field: "weight_kg", Message: rangeMessage(domain.RecipientWeight)})
	}
	if in.HeightCm != nil && !domain.RecipientHeight.Contains(*in.HeightCm) {
		errs = append(errs, RecipientError{Field: "height_cm", Message: rangeMessage(domain.RecipientHeight)})
	}
	return day, errs
}

// AddMeasurement stores a weight and/or height and updates the profile value
// when this is now the latest known one (see syncProfileOnAdd).
func (s *HealthService) AddMeasurement(ctx context.Context, a HealthActor, in MeasurementInput) (Measurement, error) {
	if !CanAccessHealth(a.Role, HealthSectionCharts, true) {
		return Measurement{}, ErrHealthForbidden
	}
	recipient, err := requireRecipient(ctx, s.Queries, a, true)
	if err != nil {
		return Measurement{}, err
	}
	if err := requireConsent(ctx, s.Queries, a); err != nil {
		return Measurement{}, err
	}
	ws, err := s.Queries.GetWorkspace(ctx, a.WorkspaceID)
	if err != nil {
		return Measurement{}, fmt.Errorf("get workspace: %w", err)
	}
	var dob *time.Time
	if recipient.DateOfBirth.Valid {
		dob = &recipient.DateOfBirth.Time
	}
	today := workspaceToday(s.now(), workspaceLocation(ws.Timezone))
	day, errs := validateMeasurementInput(in, dob, today)
	if len(errs) > 0 {
		return Measurement{}, ErrValidation{Errors: errs}
	}
	weight, err := NumericFromFloat(in.WeightKg)
	if err != nil {
		return Measurement{}, fmt.Errorf("weight_kg: %w", err)
	}
	height, err := NumericFromFloat(in.HeightCm)
	if err != nil {
		return Measurement{}, fmt.Errorf("height_cm: %w", err)
	}

	var out Measurement
	err = s.inTx(ctx, func(q *store.Queries) error {
		// One writer at a time per recipient keeps the count and the
		// "latest" comparison honest.
		locked, err := q.LockCareRecipient(ctx, store.LockCareRecipientParams{ID: a.RecipientID, WorkspaceID: a.WorkspaceID})
		if err != nil {
			return fmt.Errorf("lock recipient: %w", err)
		}
		n, err := q.CountBodyMeasurements(ctx, store.CountBodyMeasurementsParams{RecipientID: a.RecipientID, WorkspaceID: a.WorkspaceID})
		if err != nil {
			return fmt.Errorf("count measurements: %w", err)
		}
		if n >= domain.MaxMeasurements {
			return ErrValidation{Errors: []RecipientError{{
				Field: "measurements", Message: fmt.Sprintf("at most %d measurements", domain.MaxMeasurements),
			}}}
		}
		if err := syncProfileOnAdd(ctx, q, a, locked, day, today, in); err != nil {
			return err
		}
		row, err := q.CreateBodyMeasurement(ctx, store.CreateBodyMeasurementParams{
			WorkspaceID: a.WorkspaceID,
			RecipientID: a.RecipientID,
			MeasuredOn:  pgtype.Date{Time: day, Valid: true},
			WeightKg:    weight,
			HeightCm:    height,
			CreatedBy:   pgtype.UUID{Bytes: a.UserID, Valid: true},
		})
		if err != nil {
			return fmt.Errorf("create measurement: %w", err)
		}
		out = toMeasurement(row, "")
		return nil
	})
	return out, err
}

// syncProfileOnAdd updates the profile value of each field the new
// measurement carries when no other measurement of that field is newer and
// either an earlier measurement exists, the profile value is empty, or the
// measurement is dated today. A profile value from before step 4 has no
// date, so a backdated measurement must not replace it.
func syncProfileOnAdd(ctx context.Context, q *store.Queries, a HealthActor, r store.LockCareRecipientRow, day, today time.Time, in MeasurementInput) error {
	if in.WeightKg != nil {
		latest, err := q.LatestWeightMeasurement(ctx, store.LatestWeightMeasurementParams{RecipientID: a.RecipientID, WorkspaceID: a.WorkspaceID})
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("latest weight: %w", err)
		}
		hasEarlier := err == nil
		if takesProfile(hasEarlier, latest.MeasuredOn, r.WeightKg.Valid, day, today) {
			if err := q.SetRecipientWeight(ctx, store.SetRecipientWeightParams{ID: a.RecipientID, WeightKg: mustNumeric(in.WeightKg)}); err != nil {
				return fmt.Errorf("set profile weight: %w", err)
			}
		}
	}
	if in.HeightCm != nil {
		latest, err := q.LatestHeightMeasurement(ctx, store.LatestHeightMeasurementParams{RecipientID: a.RecipientID, WorkspaceID: a.WorkspaceID})
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return fmt.Errorf("latest height: %w", err)
		}
		hasEarlier := err == nil
		if takesProfile(hasEarlier, latest.MeasuredOn, r.HeightCm.Valid, day, today) {
			if err := q.SetRecipientHeight(ctx, store.SetRecipientHeightParams{ID: a.RecipientID, HeightCm: mustNumeric(in.HeightCm)}); err != nil {
				return fmt.Errorf("set profile height: %w", err)
			}
		}
	}
	return nil
}

func takesProfile(hasEarlier bool, latest pgtype.Date, profileSet bool, day, today time.Time) bool {
	if hasEarlier {
		return !day.Before(latest.Time)
	}
	return !profileSet || day.Equal(today)
}

// DeleteMeasurement removes a measurement. When it was the latest of a
// field, the profile takes the next newest; with none left the profile
// value stays.
func (s *HealthService) DeleteMeasurement(ctx context.Context, a HealthActor, id uuid.UUID) error {
	if !CanAccessHealth(a.Role, HealthSectionCharts, true) {
		return ErrHealthForbidden
	}
	if _, err := requireRecipient(ctx, s.Queries, a, true); err != nil {
		return err
	}
	return s.inTx(ctx, func(q *store.Queries) error {
		if _, err := q.LockCareRecipient(ctx, store.LockCareRecipientParams{ID: a.RecipientID, WorkspaceID: a.WorkspaceID}); err != nil {
			return fmt.Errorf("lock recipient: %w", err)
		}
		row, err := q.GetBodyMeasurement(ctx, store.GetBodyMeasurementParams{ID: id, RecipientID: a.RecipientID, WorkspaceID: a.WorkspaceID})
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrMeasurementNotFound
		}
		if err != nil {
			return fmt.Errorf("get measurement: %w", err)
		}
		key := store.LatestWeightMeasurementParams{RecipientID: a.RecipientID, WorkspaceID: a.WorkspaceID}
		wasLatestWeight, wasLatestHeight := false, false
		if row.WeightKg.Valid {
			latest, err := q.LatestWeightMeasurement(ctx, key)
			if err != nil {
				return fmt.Errorf("latest weight: %w", err)
			}
			wasLatestWeight = latest.ID == id
		}
		if row.HeightCm.Valid {
			latest, err := q.LatestHeightMeasurement(ctx, store.LatestHeightMeasurementParams(key))
			if err != nil {
				return fmt.Errorf("latest height: %w", err)
			}
			wasLatestHeight = latest.ID == id
		}
		if err := q.DeleteBodyMeasurement(ctx, store.DeleteBodyMeasurementParams{ID: id, RecipientID: a.RecipientID, WorkspaceID: a.WorkspaceID}); err != nil {
			return fmt.Errorf("delete measurement: %w", err)
		}
		if wasLatestWeight {
			next, err := q.LatestWeightMeasurement(ctx, key)
			if err == nil {
				err = q.SetRecipientWeight(ctx, store.SetRecipientWeightParams{ID: a.RecipientID, WeightKg: next.WeightKg})
			}
			if err != nil && !errors.Is(err, pgx.ErrNoRows) {
				return fmt.Errorf("fall back profile weight: %w", err)
			}
		}
		if wasLatestHeight {
			next, err := q.LatestHeightMeasurement(ctx, store.LatestHeightMeasurementParams(key))
			if err == nil {
				err = q.SetRecipientHeight(ctx, store.SetRecipientHeightParams{ID: a.RecipientID, HeightCm: next.HeightCm})
			}
			if err != nil && !errors.Is(err, pgx.ErrNoRows) {
				return fmt.Errorf("fall back profile height: %w", err)
			}
		}
		return nil
	})
}

// ProfileMeasurement is a profile edit's weight and height, before and after.
type ProfileMeasurement struct {
	WorkspaceID, RecipientID, UserID uuid.UUID
	OldWeight, NewWeight             *float64
	OldHeight, NewHeight             *float64
}

// AddProfileMeasurement records the values a profile edit changed as one
// measurement dated today in the workspace (RFC §21.3). A cleared value
// records nothing. It runs in the caller's transaction and needs no
// consent: the profile fields predate health records.
func AddProfileMeasurement(ctx context.Context, q *store.Queries, now time.Time, p ProfileMeasurement) error {
	var weight, height *float64
	if p.NewWeight != nil && !sameFloat(p.OldWeight, p.NewWeight) {
		weight = p.NewWeight
	}
	if p.NewHeight != nil && !sameFloat(p.OldHeight, p.NewHeight) {
		height = p.NewHeight
	}
	if weight == nil && height == nil {
		return nil
	}
	ws, err := q.GetWorkspace(ctx, p.WorkspaceID)
	if err != nil {
		return fmt.Errorf("get workspace: %w", err)
	}
	today := workspaceToday(now, workspaceLocation(ws.Timezone))
	if _, err := q.CreateBodyMeasurement(ctx, store.CreateBodyMeasurementParams{
		WorkspaceID: p.WorkspaceID,
		RecipientID: p.RecipientID,
		MeasuredOn:  pgtype.Date{Time: today, Valid: true},
		WeightKg:    mustNumeric(weight),
		HeightCm:    mustNumeric(height),
		CreatedBy:   pgtype.UUID{Bytes: p.UserID, Valid: true},
	}); err != nil {
		return fmt.Errorf("create profile measurement: %w", err)
	}
	return nil
}

func sameFloat(a, b *float64) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

// mustNumeric converts a value already checked against its range.
func mustNumeric(v *float64) pgtype.Numeric {
	n, err := NumericFromFloat(v)
	if err != nil {
		return pgtype.Numeric{}
	}
	return n
}

func numericFloat(n pgtype.Numeric) *float64 {
	if !n.Valid {
		return nil
	}
	f, err := n.Float64Value()
	if err != nil || !f.Valid {
		return nil
	}
	return &f.Float64
}

func toMeasurement(r store.BodyMeasurement, createdByName string) Measurement {
	m := Measurement{
		ID:            r.ID,
		MeasuredOn:    r.MeasuredOn.Time.Format(time.DateOnly),
		WeightKg:      numericFloat(r.WeightKg),
		HeightCm:      numericFloat(r.HeightCm),
		CreatedByName: createdByName,
	}
	if r.CreatedBy.Valid {
		id := uuid.UUID(r.CreatedBy.Bytes)
		m.CreatedBy = &id
	}
	return m
}
