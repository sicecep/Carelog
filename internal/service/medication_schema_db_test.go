package service_test

import (
	"context"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
)

// Database guarantees for medication plans and doses (RFC §21.3). Skipped
// without TEST_DATABASE_URL.

// insertPlan adds a plan straight into the table and returns its ID.
func insertPlan(t *testing.T, f healthFixture, times, weekdays string) (uuid.UUID, error) {
	t.Helper()
	var id uuid.UUID
	err := f.pool.QueryRow(context.Background(),
		`INSERT INTO medication_plans (workspace_id, recipient_id, name, dose_text, times, weekdays, effective_from)
		 VALUES ($1, $2, 'Obat tensi', '1 tablet', $3::time[], $4::smallint[], now()) RETURNING id`,
		f.workspace, f.recipient, times, weekdays).Scan(&id)
	return id, err
}

// insertEntry adds a medication entry to a report for the caregiver.
func insertEntry(t *testing.T, f healthFixture) uuid.UUID {
	t.Helper()
	ctx := context.Background()
	var reportID, entryID uuid.UUID
	require.NoError(t, f.pool.QueryRow(ctx,
		`INSERT INTO daily_reports (workspace_id, recipient_id, contributor_id, contributor_role, report_date, report_type)
		 VALUES ($1, $2, $3, 'caregiver', CURRENT_DATE, 'detailed') RETURNING id`,
		f.workspace, f.recipient, f.caregiverID).Scan(&reportID))
	require.NoError(t, f.pool.QueryRow(ctx,
		`INSERT INTO report_entries (report_id, category, subcategory, occurred_at)
		 VALUES ($1, 'medication', 'custom', now()) RETURNING id`, reportID).Scan(&entryID))
	return entryID
}

func TestMedicationSchema(t *testing.T) {
	f := newHealthFixture(t)
	ctx := context.Background()

	t.Run("at most six times a day", func(t *testing.T) {
		_, err := insertPlan(t, f, "{07:00,08:00,09:00,10:00,11:00,12:00,13:00}", "{1,2,3,4,5,6,7}")
		require.ErrorContains(t, err, "violates check constraint")
	})
	t.Run("weekdays are ISO 1 to 7", func(t *testing.T) {
		_, err := insertPlan(t, f, "{07:00}", "{0}")
		require.ErrorContains(t, err, "violates check constraint")
	})

	planID, err := insertPlan(t, f, "{07:00,19:00}", "{1,2,3,4,5,6,7}")
	require.NoError(t, err)

	t.Run("one record per dose", func(t *testing.T) {
		_, err := f.pool.Exec(ctx,
			`INSERT INTO medication_doses (workspace_id, recipient_id, plan_id, due_at, status)
			 VALUES ($1, $2, $3, '2026-12-18T00:00:00Z', 'unrecorded')`, f.workspace, f.recipient, planID)
		require.NoError(t, err)
		_, err = f.pool.Exec(ctx,
			`INSERT INTO medication_doses (workspace_id, recipient_id, plan_id, due_at, status)
			 VALUES ($1, $2, $3, '2026-12-18T00:00:00Z', 'unrecorded')`, f.workspace, f.recipient, planID)
		require.ErrorContains(t, err, "duplicate key")
	})
	t.Run("a recorded dose needs its entry", func(t *testing.T) {
		_, err := f.pool.Exec(ctx,
			`INSERT INTO medication_doses (workspace_id, recipient_id, plan_id, due_at, status)
			 VALUES ($1, $2, $3, '2026-12-18T12:00:00Z', 'given')`, f.workspace, f.recipient, planID)
		require.ErrorContains(t, err, "violates check constraint")
	})
	t.Run("deleting the entry deletes the dose", func(t *testing.T) {
		entryID := insertEntry(t, f)
		_, err := f.pool.Exec(ctx,
			`INSERT INTO medication_doses (workspace_id, recipient_id, plan_id, due_at, status, entry_id, recorded_by, recorded_at)
			 VALUES ($1, $2, $3, '2026-12-19T00:00:00Z', 'given', $4, $5, now())`,
			f.workspace, f.recipient, planID, entryID, f.caregiverID)
		require.NoError(t, err)
		_, err = f.pool.Exec(ctx, `DELETE FROM report_entries WHERE id = $1`, entryID)
		require.NoError(t, err)
		var n int
		require.NoError(t, f.pool.QueryRow(ctx,
			`SELECT count(*) FROM medication_doses WHERE plan_id = $1 AND due_at = '2026-12-19T00:00:00Z'`, planID).Scan(&n))
		require.Zero(t, n)
	})
}
