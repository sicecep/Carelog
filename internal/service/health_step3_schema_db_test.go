package service_test

import (
	"context"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
)

// Database guarantees for visits, health files and the file deletion outbox
// (RFC §21.3, §21.6). Skipped without TEST_DATABASE_URL.

func insertVisit(t *testing.T, f healthFixture, visited, next string) (uuid.UUID, error) {
	t.Helper()
	var id uuid.UUID
	var nextArg any
	if next != "" {
		nextArg = next
	}
	err := f.pool.QueryRow(context.Background(),
		`INSERT INTO health_visits (workspace_id, recipient_id, visited_on, next_visit_on, details_enc)
		 VALUES ($1, $2, $3::date, $4::date, '\x00') RETURNING id`,
		f.workspace, f.recipient, visited, nextArg).Scan(&id)
	return id, err
}

func insertFile(f healthFixture, visitID, vaccinationID any, fileID string) error {
	_, err := f.pool.Exec(context.Background(),
		`INSERT INTO health_files (workspace_id, recipient_id, visit_id, vaccination_id, file_path, provider_file_id)
		 VALUES ($1, $2, $3, $4, '/workspaces/w/health/r/x.jpg', $5)`,
		f.workspace, f.recipient, visitID, vaccinationID, fileID)
	return err
}

func TestHealthStep3Schema(t *testing.T) {
	f := newHealthFixture(t)
	ctx := context.Background()
	// Outbox rows outlive their workspace by design; remove this run's.
	t.Cleanup(func() {
		_, _ = f.pool.Exec(context.Background(), `DELETE FROM health_file_deletions WHERE workspace_id = $1`, f.workspace)
	})

	t.Run("next check-up must come after the visit", func(t *testing.T) {
		_, err := insertVisit(t, f, "2026-12-01", "2026-12-01")
		require.ErrorContains(t, err, "violates check constraint")
	})

	visitID, err := insertVisit(t, f, "2026-12-01", "2026-12-15")
	require.NoError(t, err)
	var vaccinationID uuid.UUID
	require.NoError(t, f.pool.QueryRow(ctx,
		`INSERT INTO vaccinations (workspace_id, recipient_id, vaccine_name, given_on)
		 VALUES ($1, $2, 'MR', '2026-03-01') RETURNING id`, f.workspace, f.recipient).Scan(&vaccinationID))

	t.Run("a file belongs to exactly one record", func(t *testing.T) {
		require.ErrorContains(t, insertFile(f, visitID, vaccinationID, "both"), "violates check constraint")
		require.ErrorContains(t, insertFile(f, nil, nil, "neither"), "violates check constraint")
		require.NoError(t, insertFile(f, nil, vaccinationID, "vac-1"))
	})

	t.Run("deleting a visit deletes its files but keeps queued deletions", func(t *testing.T) {
		require.NoError(t, insertFile(f, visitID, nil, "visit-1"))
		_, err := f.pool.Exec(ctx,
			`INSERT INTO health_file_deletions (workspace_id, provider_file_id) VALUES ($1, 'visit-1')`, f.workspace)
		require.NoError(t, err)
		_, err = f.pool.Exec(ctx, `DELETE FROM health_visits WHERE id = $1`, visitID)
		require.NoError(t, err)
		var files, queued int
		require.NoError(t, f.pool.QueryRow(ctx, `SELECT count(*) FROM health_files WHERE visit_id = $1`, visitID).Scan(&files))
		require.NoError(t, f.pool.QueryRow(ctx,
			`SELECT count(*) FROM health_file_deletions WHERE workspace_id = $1 AND provider_file_id = 'visit-1'`, f.workspace).Scan(&queued))
		require.Zero(t, files)
		require.Equal(t, 1, queued)
	})

	t.Run("a queued deletion names a file or a folder, not both", func(t *testing.T) {
		_, err := f.pool.Exec(ctx,
			`INSERT INTO health_file_deletions (workspace_id, provider_file_id, folder_path) VALUES ($1, 'x', '/f/')`, f.workspace)
		require.ErrorContains(t, err, "violates check constraint")
		_, err = f.pool.Exec(ctx, `INSERT INTO health_file_deletions (workspace_id) VALUES ($1)`, f.workspace)
		require.ErrorContains(t, err, "violates check constraint")
	})

	t.Run("queued deletions survive the workspace", func(t *testing.T) {
		_, err := f.pool.Exec(ctx,
			`INSERT INTO health_file_deletions (workspace_id, folder_path) VALUES ($1, '/workspaces/w/health/')`, f.workspace)
		require.NoError(t, err)
		_, err = f.pool.Exec(ctx, `DELETE FROM workspaces WHERE id = $1`, f.workspace)
		require.NoError(t, err)
		var queued int
		require.NoError(t, f.pool.QueryRow(ctx,
			`SELECT count(*) FROM health_file_deletions WHERE workspace_id = $1`, f.workspace).Scan(&queued))
		require.Equal(t, 2, queued)
	})
}
