package http

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/sicecep/carelog/internal/http/middleware"
)

// RFC §21.3: a weight or height changed on the profile is also a
// measurement dated today, so the chart has it.
func TestUpdateRecipient_AddsMeasurement(t *testing.T) {
	q, pool, done := shiftTestPool(t)
	defer done()
	ctx := context.Background()

	var ws, rec, user uuid.UUID
	require.NoError(t, pool.QueryRow(ctx, `INSERT INTO workspaces (name) VALUES ('Measure') RETURNING id`).Scan(&ws))
	defer func() { _, _ = pool.Exec(ctx, `DELETE FROM workspaces WHERE id=$1`, ws) }()
	require.NoError(t, pool.QueryRow(ctx, `INSERT INTO users (email) VALUES ($1) RETURNING id`, "measure-"+uuid.NewString()+"@carelog.test").Scan(&user))
	defer func() { _, _ = pool.Exec(ctx, `DELETE FROM users WHERE id=$1`, user) }()
	require.NoError(t, pool.QueryRow(ctx,
		`INSERT INTO care_recipients (workspace_id, full_name, care_type, weight_kg) VALUES ($1, 'Oma', 'elderly', 60) RETURNING id`,
		ws).Scan(&rec))

	patch := func(body string) {
		r := httptest.NewRequest(http.MethodPatch, "/", strings.NewReader(body))
		rctx := chi.NewRouteContext()
		rctx.URLParams.Add("recipientID", rec.String())
		rc := context.WithValue(r.Context(), middleware.WorkspaceIDKey, ws)
		rc = context.WithValue(rc, middleware.WorkspaceRoleKey, "owner")
		rc = context.WithValue(rc, middleware.UserIDKey, user)
		rc = context.WithValue(rc, chi.RouteCtxKey, rctx)
		h := &RecipientHandlers{Queries: q, Pool: pool}
		require.NoError(t, h.handleUpdateRecipient(httptest.NewRecorder(), r.WithContext(rc)))
	}
	count := func() (n int) {
		require.NoError(t, pool.QueryRow(ctx, `SELECT count(*) FROM body_measurements WHERE recipient_id=$1`, rec).Scan(&n))
		return n
	}

	patch(`{"full_name":"Oma Sari"}`)
	require.Zero(t, count(), "weight unchanged")
	patch(`{"weight_kg":61.5}`)
	require.Equal(t, 1, count())
	var w float64
	var by uuid.UUID
	require.NoError(t, pool.QueryRow(ctx,
		`SELECT weight_kg::float8, created_by FROM body_measurements WHERE recipient_id=$1`, rec).Scan(&w, &by))
	require.Equal(t, 61.5, w)
	require.Equal(t, user, by)
}

// A profile edit that waits on a concurrent measurement write must merge
// the values that write committed, not the ones it read before waiting.
func TestUpdateRecipient_KeepsConcurrentWeight(t *testing.T) {
	q, pool, done := shiftTestPool(t)
	defer done()
	ctx := context.Background()

	var ws, rec, user uuid.UUID
	require.NoError(t, pool.QueryRow(ctx, `INSERT INTO workspaces (name) VALUES ('Race') RETURNING id`).Scan(&ws))
	defer func() { _, _ = pool.Exec(ctx, `DELETE FROM workspaces WHERE id=$1`, ws) }()
	require.NoError(t, pool.QueryRow(ctx, `INSERT INTO users (email) VALUES ($1) RETURNING id`, "race-"+uuid.NewString()+"@carelog.test").Scan(&user))
	defer func() { _, _ = pool.Exec(ctx, `DELETE FROM users WHERE id=$1`, user) }()
	require.NoError(t, pool.QueryRow(ctx,
		`INSERT INTO care_recipients (workspace_id, full_name, care_type, weight_kg) VALUES ($1, 'Oma', 'elderly', 60) RETURNING id`,
		ws).Scan(&rec))

	// Stand in for AddMeasurement: hold the row lock and change the weight.
	tx, err := pool.Begin(ctx)
	require.NoError(t, err)
	defer func() { _ = tx.Rollback(ctx) }()
	_, err = tx.Exec(ctx, `SELECT id FROM care_recipients WHERE id=$1 FOR UPDATE`, rec)
	require.NoError(t, err)

	errc := make(chan error, 1)
	go func() {
		r := httptest.NewRequest(http.MethodPatch, "/", strings.NewReader(`{"full_name":"Oma Sari"}`))
		rctx := chi.NewRouteContext()
		rctx.URLParams.Add("recipientID", rec.String())
		rc := context.WithValue(r.Context(), middleware.WorkspaceIDKey, ws)
		rc = context.WithValue(rc, middleware.WorkspaceRoleKey, "owner")
		rc = context.WithValue(rc, middleware.UserIDKey, user)
		rc = context.WithValue(rc, chi.RouteCtxKey, rctx)
		h := &RecipientHandlers{Queries: q, Pool: pool}
		errc <- h.handleUpdateRecipient(httptest.NewRecorder(), r.WithContext(rc))
	}()

	// Wait until the PATCH is blocked on the row lock.
	require.Eventually(t, func() bool {
		var n int
		_ = pool.QueryRow(ctx, `SELECT count(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()`).Scan(&n)
		return n > 0
	}, 5*time.Second, 20*time.Millisecond)

	_, err = tx.Exec(ctx, `UPDATE care_recipients SET weight_kg = 61 WHERE id=$1`, rec)
	require.NoError(t, err)
	require.NoError(t, tx.Commit(ctx))
	require.NoError(t, <-errc)

	var name string
	var weight float64
	require.NoError(t, pool.QueryRow(ctx, `SELECT full_name, weight_kg::float8 FROM care_recipients WHERE id=$1`, rec).Scan(&name, &weight))
	require.Equal(t, "Oma Sari", name)
	require.Equal(t, 61.0, weight, "the committed weight survives the name edit")
}
