package service_test

import (
	"context"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/sicecep/carelog/internal/domain"
	"github.com/sicecep/carelog/internal/service"
)

// Growth and vitals charts (PRD §6.12 HRC-005, RFC §21.8). Skipped without
// TEST_DATABASE_URL.

// chartFixture is a health fixture in Jakarta on a chosen plan, with a
// named caregiver.
func chartFixture(t *testing.T, plan string) healthFixture {
	t.Helper()
	f := newHealthFixture(t)
	ctx := context.Background()
	_, err := f.pool.Exec(ctx, `UPDATE workspaces SET plan = $2, timezone = 'Asia/Jakarta' WHERE id = $1`, f.workspace, plan)
	require.NoError(t, err)
	_, err = f.pool.Exec(ctx, `UPDATE users SET full_name = 'Sari' WHERE id = $1`, f.caregiverID)
	require.NoError(t, err)
	return f
}

func (f healthFixture) setPlan(t *testing.T, plan string) {
	t.Helper()
	_, err := f.pool.Exec(context.Background(), `UPDATE workspaces SET plan = $2 WHERE id = $1`, f.workspace, plan)
	require.NoError(t, err)
}

// insertVital logs a vital as the caregiver would, at a given instant.
func (f healthFixture) insertVital(t *testing.T, sub string, at time.Time, valueJSON string) uuid.UUID {
	t.Helper()
	ctx := context.Background()
	jakarta, _ := time.LoadLocation("Asia/Jakarta")
	var report, entry uuid.UUID
	require.NoError(t, f.pool.QueryRow(ctx,
		`INSERT INTO daily_reports (workspace_id, recipient_id, report_date, contributor_id, contributor_role)
		 VALUES ($1, $2, $3::date, $4, 'caregiver')
		 ON CONFLICT (recipient_id, report_date, contributor_id) DO UPDATE SET updated_at = now()
		 RETURNING id`,
		f.workspace, f.recipient, at.In(jakarta).Format(time.DateOnly), f.caregiverID).Scan(&report))
	require.NoError(t, f.pool.QueryRow(ctx,
		`INSERT INTO report_entries (report_id, category, subcategory, value_json, occurred_at)
		 VALUES ($1, 'health', $2, $3::jsonb, $4) RETURNING id`,
		report, sub, valueJSON, at).Scan(&entry))
	return entry
}

func (f healthFixture) insertMeasurementOn(t *testing.T, day string, weight, height any) uuid.UUID {
	t.Helper()
	var id uuid.UUID
	require.NoError(t, f.pool.QueryRow(context.Background(),
		`INSERT INTO body_measurements (workspace_id, recipient_id, measured_on, weight_kg, height_cm, created_by)
		 VALUES ($1, $2, $3::date, $4, $5, $6) RETURNING id`,
		f.workspace, f.recipient, day, weight, height, f.ownerID).Scan(&id))
	return id
}

// jakartaDaysAgo is a Jakarta wall-clock time n days before today.
func jakartaDaysAgo(n, hour, minute int) time.Time {
	jakarta, _ := time.LoadLocation("Asia/Jakarta")
	y, m, d := time.Now().In(jakarta).Date()
	return time.Date(y, m, d-n, hour, minute, 0, 0, jakarta)
}

func TestChartPoints(t *testing.T) {
	ctx := context.Background()

	t.Run("range 7 is seven local days", func(t *testing.T) {
		f := chartFixture(t, "free")
		inside := f.insertVital(t, "blood_pressure", jakartaDaysAgo(6, 6, 30), `{"systolic":134,"diastolic":82}`)
		f.insertVital(t, "blood_pressure", jakartaDaysAgo(7, 23, 30), `{"systolic":140,"diastolic":90}`)
		pts, err := f.svc.ChartPoints(ctx, f.owner(), domain.ChartMetricBloodPressure, service.ChartRange7)
		require.NoError(t, err)
		require.Len(t, pts, 1)
		require.Equal(t, inside, pts[0].ID)
		require.Equal(t, map[string]float64{"systolic": 134, "diastolic": 82}, pts[0].Values)
		require.Equal(t, "entry", pts[0].Source)
		require.Equal(t, "Sari", pts[0].LoggedByName)
		require.False(t, pts[0].DateOnly)
	})

	t.Run("weight merges measurements and entries", func(t *testing.T) {
		f := chartFixture(t, "pro")
		m := f.insertMeasurementOn(t, jakartaDaysAgo(3, 0, 0).Format(time.DateOnly), 61.0, nil)
		e := f.insertVital(t, "weight", jakartaDaysAgo(1, 8, 0), `{"value":62.5}`)
		pts, err := f.svc.ChartPoints(ctx, f.caregiver(), domain.ChartMetricWeight, service.ChartRange7)
		require.NoError(t, err)
		require.Len(t, pts, 2)
		require.Equal(t, m, pts[0].ID)
		require.Equal(t, "measurement", pts[0].Source)
		require.True(t, pts[0].DateOnly)
		require.Equal(t, 61.0, pts[0].Values["value"])
		require.Equal(t, e, pts[1].ID)
		require.Equal(t, 62.5, pts[1].Values["value"])
	})

	t.Run("Free: all keeps every measurement, entries stay in the plan window", func(t *testing.T) {
		f := chartFixture(t, "free")
		old := f.insertMeasurementOn(t, "2019-06-01", 50.0, nil)
		f.insertVital(t, "weight", jakartaDaysAgo(20, 8, 0), `{"value":55}`)
		recent := f.insertVital(t, "weight", jakartaDaysAgo(2, 8, 0), `{"value":56}`)
		pts, err := f.svc.ChartPoints(ctx, f.viewer(), domain.ChartMetricWeight, service.ChartRangeAll)
		require.NoError(t, err)
		require.Len(t, pts, 2)
		require.Equal(t, old, pts[0].ID)
		require.Equal(t, recent, pts[1].ID)

		_, err = f.svc.ChartPoints(ctx, f.owner(), domain.ChartMetricBloodPressure, service.ChartRange30)
		require.ErrorAs(t, err, &service.ErrUpgradeRequired{})
	})

	t.Run("a downgrade hides old entries, not measurements", func(t *testing.T) {
		f := chartFixture(t, "pro")
		f.insertVital(t, "blood_pressure", jakartaDaysAgo(20, 8, 0), `{"systolic":130,"diastolic":80}`)
		f.insertMeasurementOn(t, jakartaDaysAgo(20, 0, 0).Format(time.DateOnly), 60.0, nil)
		pts, err := f.svc.ChartPoints(ctx, f.owner(), domain.ChartMetricBloodPressure, service.ChartRange30)
		require.NoError(t, err)
		require.Len(t, pts, 1)
		f.setPlan(t, "free")
		pts, err = f.svc.ChartPoints(ctx, f.owner(), domain.ChartMetricBloodPressure, service.ChartRange7)
		require.NoError(t, err)
		require.Empty(t, pts)
		pts, err = f.svc.ChartPoints(ctx, f.owner(), domain.ChartMetricWeight, service.ChartRangeAll)
		require.NoError(t, err)
		require.Len(t, pts, 1)
	})

	t.Run("edited, undone and malformed entries", func(t *testing.T) {
		f := chartFixture(t, "pro")
		edited := f.insertVital(t, "temperature", jakartaDaysAgo(1, 8, 0), `{"value":37.0}`)
		undone := f.insertVital(t, "temperature", jakartaDaysAgo(1, 9, 0), `{"value":38.0}`)
		f.insertVital(t, "blood_pressure", jakartaDaysAgo(1, 8, 0), `{"diastolic":80}`)
		good := f.insertVital(t, "blood_pressure", jakartaDaysAgo(1, 9, 0), `{"systolic":120,"diastolic":80}`)
		_, err := f.pool.Exec(ctx, `UPDATE report_entries SET value_json = '{"value":37.4}' WHERE id = $1`, edited)
		require.NoError(t, err)
		_, err = f.pool.Exec(ctx, `DELETE FROM report_entries WHERE id = $1`, undone)
		require.NoError(t, err)

		pts, err := f.svc.ChartPoints(ctx, f.owner(), domain.ChartMetricTemperature, service.ChartRange7)
		require.NoError(t, err)
		require.Len(t, pts, 1)
		require.Equal(t, 37.4, pts[0].Values["value"])

		pts, err = f.svc.ChartPoints(ctx, f.owner(), domain.ChartMetricBloodPressure, service.ChartRange7)
		require.NoError(t, err)
		require.Len(t, pts, 1, "the reading without systolic is skipped")
		require.Equal(t, good, pts[0].ID)
	})

	t.Run("height without measurements is empty", func(t *testing.T) {
		f := chartFixture(t, "pro")
		pts, err := f.svc.ChartPoints(ctx, f.owner(), domain.ChartMetricHeight, service.ChartRange7)
		require.NoError(t, err)
		require.Empty(t, pts)
	})

	t.Run("all is for weight and height only", func(t *testing.T) {
		f := chartFixture(t, "pro")
		_, err := f.svc.ChartPoints(ctx, f.owner(), domain.ChartMetricBloodPressure, service.ChartRangeAll)
		var verr service.ErrValidation
		require.ErrorAs(t, err, &verr)
		require.Equal(t, "range", verr.Errors[0].Field)
	})

	t.Run("roles", func(t *testing.T) {
		f := chartFixture(t, "pro")
		for _, a := range []service.HealthActor{f.owner(), f.caregiver(), f.viewer()} {
			_, err := f.svc.ChartPoints(ctx, a, domain.ChartMetricWeight, service.ChartRange7)
			require.NoError(t, err)
		}
		stranger := f.owner()
		stranger.Role = ""
		_, err := f.svc.ChartPoints(ctx, stranger, domain.ChartMetricWeight, service.ChartRange7)
		require.ErrorIs(t, err, service.ErrHealthForbidden)
	})
}

func TestChartIndex(t *testing.T) {
	ctx := context.Background()

	t.Run("only metrics with data, in order", func(t *testing.T) {
		f := chartFixture(t, "pro")
		f.insertVital(t, "spo2", jakartaDaysAgo(1, 8, 0), `{"value":97}`)
		f.insertVital(t, "blood_pressure", jakartaDaysAgo(2, 8, 0), `{"systolic":130,"diastolic":85}`)
		f.insertVital(t, "blood_pressure", jakartaDaysAgo(1, 8, 0), `{"systolic":134,"diastolic":82}`)
		f.insertMeasurementOn(t, "2019-06-01", 50.0, 150.0)
		idx, err := f.svc.ChartIndex(ctx, f.viewer())
		require.NoError(t, err)
		var got []domain.ChartMetric
		for _, m := range idx.Metrics {
			got = append(got, m.Metric)
		}
		require.Equal(t, []domain.ChartMetric{
			domain.ChartMetricWeight, domain.ChartMetricHeight, domain.ChartMetricBloodPressure, domain.ChartMetricSpO2,
		}, got)
		bp := idx.Metrics[2]
		require.Equal(t, 2, bp.Count)
		require.Equal(t, 134.0, bp.Latest.Values["systolic"])
		require.Equal(t, []service.ChartRange{service.ChartRange7, service.ChartRange30, service.ChartRange90}, idx.Ranges)
		require.Empty(t, idx.LockedRanges)
	})

	t.Run("Free locks the longer ranges", func(t *testing.T) {
		f := chartFixture(t, "free")
		idx, err := f.svc.ChartIndex(ctx, f.owner())
		require.NoError(t, err)
		require.Empty(t, idx.Metrics)
		require.Equal(t, []service.ChartRange{service.ChartRange7}, idx.Ranges)
		require.Equal(t, []service.ChartRange{service.ChartRange30, service.ChartRange90}, idx.LockedRanges)
	})
}
