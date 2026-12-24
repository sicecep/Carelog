package http

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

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
