package service_test

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"
)

// Database guarantees for body measurements and the summary plan flag
// (RFC §21.3 step 4). Skipped without TEST_DATABASE_URL.

func insertMeasurement(f healthFixture, weight, height any) error {
	_, err := f.pool.Exec(context.Background(),
		`INSERT INTO body_measurements (workspace_id, recipient_id, measured_on, weight_kg, height_cm)
		 VALUES ($1, $2, '2026-12-01', $3, $4)`,
		f.workspace, f.recipient, weight, height)
	return err
}

func TestHealthStep4Schema(t *testing.T) {
	f := newHealthFixture(t)
	ctx := context.Background()

	t.Run("a measurement has a weight or a height", func(t *testing.T) {
		require.ErrorContains(t, insertMeasurement(f, nil, nil), "violates check constraint")
	})
	t.Run("values stay in range", func(t *testing.T) {
		require.ErrorContains(t, insertMeasurement(f, 0.4, nil), "violates check constraint")
		require.ErrorContains(t, insertMeasurement(f, nil, 251), "violates check constraint")
		require.NoError(t, insertMeasurement(f, 0.5, nil))
		require.NoError(t, insertMeasurement(f, nil, 250))
		require.NoError(t, insertMeasurement(f, 62.5, 150.5))
	})
	t.Run("deleting the recipient deletes its measurements", func(t *testing.T) {
		_, err := f.pool.Exec(ctx, `DELETE FROM care_recipients WHERE id = $1`, f.recipient)
		require.NoError(t, err)
		var n int
		require.NoError(t, f.pool.QueryRow(ctx,
			`SELECT count(*) FROM body_measurements WHERE recipient_id = $1`, f.recipient).Scan(&n))
		require.Zero(t, n)
	})
	t.Run("the summary is a Starter and Pro feature", func(t *testing.T) {
		rows, err := f.pool.Query(ctx, `SELECT plan, health_summary FROM plan_configs`)
		require.NoError(t, err)
		got := map[string]bool{}
		for rows.Next() {
			var plan string
			var on bool
			require.NoError(t, rows.Scan(&plan, &on))
			got[plan] = on
		}
		require.NoError(t, rows.Err())
		require.Equal(t, map[string]bool{"free": false, "starter": true, "pro": true}, got)
	})
}
