package service_test

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/sicecep/carelog/internal/domain"
	"github.com/sicecep/carelog/internal/service"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// Owner-added weight and height and their sync with the profile (PRD §6.12
// HRC-005 (2), RFC §21.3 "Existing columns"). Skipped without TEST_DATABASE_URL.

func kg(v float64) *float64 { return &v }

// workspaceDay is today, or today plus offset days, in the fixture workspace's timezone.
func (f healthFixture) workspaceDay(t *testing.T, offset int) string {
	t.Helper()
	var day time.Time
	require.NoError(t, f.pool.QueryRow(context.Background(),
		`SELECT ((now() AT TIME ZONE timezone)::date + $2::int) FROM workspaces WHERE id = $1`, f.workspace, offset).Scan(&day))
	return day.Format(time.DateOnly)
}

func (f healthFixture) profile(t *testing.T) (weight, height *float64) {
	t.Helper()
	require.NoError(t, f.pool.QueryRow(context.Background(),
		`SELECT weight_kg::float8, height_cm::float8 FROM care_recipients WHERE id = $1`, f.recipient).Scan(&weight, &height))
	return weight, height
}

func (f healthFixture) setProfileWeight(t *testing.T, w *float64) {
	t.Helper()
	_, err := f.pool.Exec(context.Background(), `UPDATE care_recipients SET weight_kg = $2 WHERE id = $1`, f.recipient, w)
	require.NoError(t, err)
}

func (f healthFixture) clearMeasurements(t *testing.T) {
	t.Helper()
	_, err := f.pool.Exec(context.Background(), `DELETE FROM body_measurements WHERE recipient_id = $1`, f.recipient)
	require.NoError(t, err)
}

func TestMeasurements(t *testing.T) {
	f := newHealthFixture(t)
	ctx := context.Background()
	in := service.MeasurementInput{MeasuredOn: "2026-12-01", WeightKg: kg(62.5)}

	t.Run("consent comes first", func(t *testing.T) {
		_, err := f.svc.AddMeasurement(ctx, f.owner(), in)
		require.ErrorIs(t, err, service.ErrHealthConsentRequired)
	})
	require.NoError(t, f.svc.AcceptConsent(ctx, f.owner()))

	t.Run("only the owner adds", func(t *testing.T) {
		for _, a := range []service.HealthActor{f.caregiver(), f.viewer()} {
			_, err := f.svc.AddMeasurement(ctx, a, in)
			require.ErrorIs(t, err, service.ErrHealthForbidden)
		}
		m, err := f.svc.AddMeasurement(ctx, f.owner(), in)
		require.NoError(t, err)
		require.Equal(t, "2026-12-01", m.MeasuredOn)
		require.Equal(t, 62.5, *m.WeightKg)
		require.Nil(t, m.HeightCm)
		for _, a := range []service.HealthActor{f.caregiver(), f.viewer()} {
			require.ErrorIs(t, f.svc.DeleteMeasurement(ctx, a, m.ID), service.ErrHealthForbidden)
		}
	})

	t.Run("profile sync", func(t *testing.T) {
		add := func(day string, w float64) service.Measurement {
			m, err := f.svc.AddMeasurement(ctx, f.owner(), service.MeasurementInput{MeasuredOn: day, WeightKg: kg(w)})
			require.NoError(t, err)
			return m
		}
		weight := func() *float64 { w, _ := f.profile(t); return w }

		f.clearMeasurements(t)
		f.setProfileWeight(t, kg(70))
		add("2019-06-01", 62)
		require.Equal(t, 70.0, *weight(), "an undated profile value outranks a backdated measurement")
		add(f.workspaceDay(t, 0), 68)
		require.Equal(t, 68.0, *weight(), "today's measurement replaces it")

		f.clearMeasurements(t)
		f.setProfileWeight(t, nil)
		add("2019-06-01", 62)
		require.Equal(t, 62.0, *weight(), "an empty profile takes any measurement")

		f.clearMeasurements(t)
		f.setProfileWeight(t, kg(70))
		first := add("2026-12-01", 65)
		require.Equal(t, 70.0, *weight())
		latest := add("2026-12-10", 66)
		require.Equal(t, 66.0, *weight(), "newer than an earlier measurement")
		add("2026-11-01", 60)
		require.Equal(t, 66.0, *weight(), "older than the latest")

		require.NoError(t, f.svc.DeleteMeasurement(ctx, f.owner(), latest.ID))
		require.Equal(t, 65.0, *weight(), "deleting the latest falls back to the next newest")
		f.clearMeasurements(t)
		only := add(f.workspaceDay(t, 0), 64)
		require.NoError(t, f.svc.DeleteMeasurement(ctx, f.owner(), only.ID))
		require.Equal(t, 64.0, *weight(), "deleting the only one leaves the profile value")
		_ = first
	})

	t.Run("a height measurement leaves the weight alone", func(t *testing.T) {
		f.clearMeasurements(t)
		f.setProfileWeight(t, kg(70))
		_, err := f.svc.AddMeasurement(ctx, f.owner(), service.MeasurementInput{MeasuredOn: f.workspaceDay(t, 0), HeightCm: kg(150)})
		require.NoError(t, err)
		w, h := f.profile(t)
		require.Equal(t, 70.0, *w)
		require.Equal(t, 150.0, *h)
	})

	t.Run("validation", func(t *testing.T) {
		_, err := f.svc.AddMeasurement(ctx, f.owner(), service.MeasurementInput{MeasuredOn: f.workspaceDay(t, 1), WeightKg: kg(60)})
		var verr service.ErrValidation
		require.ErrorAs(t, err, &verr)
		require.Equal(t, "measured_on", verr.Errors[0].Field)
	})

	t.Run("at most 1,000 per recipient", func(t *testing.T) {
		f.clearMeasurements(t)
		_, err := f.pool.Exec(ctx,
			`INSERT INTO body_measurements (workspace_id, recipient_id, measured_on, weight_kg)
			 SELECT $1, $2, '2020-01-01'::date + g, 60 FROM generate_series(1, $3::int) g`,
			f.workspace, f.recipient, domain.MaxMeasurements)
		require.NoError(t, err)
		_, err = f.svc.AddMeasurement(ctx, f.owner(), in)
		var verr service.ErrValidation
		require.ErrorAs(t, err, &verr)
		require.Equal(t, "measurements", verr.Errors[0].Field)
		f.clearMeasurements(t)
	})

	t.Run("another recipient's measurement is not found", func(t *testing.T) {
		var other uuid.UUID
		require.NoError(t, f.pool.QueryRow(ctx,
			`INSERT INTO care_recipients (workspace_id, full_name, care_type) VALUES ($1,'Opa','elderly') RETURNING id`,
			f.workspace).Scan(&other))
		var id uuid.UUID
		require.NoError(t, f.pool.QueryRow(ctx,
			`INSERT INTO body_measurements (workspace_id, recipient_id, measured_on, weight_kg) VALUES ($1,$2,'2026-12-01',60) RETURNING id`,
			f.workspace, other).Scan(&id))
		require.ErrorIs(t, f.svc.DeleteMeasurement(ctx, f.owner(), id), service.ErrMeasurementNotFound)
	})

	t.Run("an archived recipient takes no writes", func(t *testing.T) {
		_, err := f.pool.Exec(ctx, `UPDATE care_recipients SET is_active = false WHERE id = $1`, f.recipient)
		require.NoError(t, err)
		_, err = f.svc.AddMeasurement(ctx, f.owner(), in)
		require.ErrorIs(t, err, service.ErrRecipientNotFound)
	})
}

// RFC §21.3: changing weight or height on the profile also adds a
// measurement dated today; changing nothing adds none.
func TestUpdateRecipient_AddsMeasurement(t *testing.T) {
	f := newHealthFixture(t)
	ctx := context.Background()
	q := store.New(f.pool)
	count := func() (n int, w, h *float64) {
		require.NoError(t, f.pool.QueryRow(ctx,
			`SELECT count(*), max(weight_kg)::float8, max(height_cm)::float8 FROM body_measurements WHERE recipient_id = $1`,
			f.recipient).Scan(&n, &w, &h))
		return
	}
	p := service.ProfileMeasurement{WorkspaceID: f.workspace, RecipientID: f.recipient, UserID: f.ownerID}

	p.OldWeight, p.NewWeight = kg(60), kg(60)
	require.NoError(t, service.AddProfileMeasurement(ctx, q, time.Now(), p))
	n, _, _ := count()
	require.Zero(t, n, "nothing changed")

	p.NewWeight = kg(61)
	require.NoError(t, service.AddProfileMeasurement(ctx, q, time.Now(), p))
	n, w, h := count()
	require.Equal(t, 1, n)
	require.Equal(t, 61.0, *w)
	require.Nil(t, h, "only the changed field")
	var day time.Time
	require.NoError(t, f.pool.QueryRow(ctx, `SELECT measured_on FROM body_measurements WHERE recipient_id = $1`, f.recipient).Scan(&day))
	require.Equal(t, f.workspaceDay(t, 0), day.Format(time.DateOnly))

	p.OldWeight, p.NewWeight = kg(61), kg(62)
	p.OldHeight, p.NewHeight = nil, kg(150)
	require.NoError(t, service.AddProfileMeasurement(ctx, q, time.Now(), p))
	var both int
	require.NoError(t, f.pool.QueryRow(ctx,
		`SELECT count(*) FROM body_measurements WHERE recipient_id = $1 AND weight_kg = 62 AND height_cm = 150`, f.recipient).Scan(&both))
	require.Equal(t, 1, both, "both changes in one row")

	p.OldHeight, p.NewHeight = kg(150), nil
	p.OldWeight, p.NewWeight = kg(62), kg(62)
	require.NoError(t, service.AddProfileMeasurement(ctx, q, time.Now(), p))
	n, _, _ = count()
	require.Equal(t, 2, n, "clearing a value records nothing")
}
