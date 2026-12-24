package http

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/sicecep/carelog/internal/http/middleware"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// Shifts are a Pro feature (plan gating, 2026-12-24). An open shift can
// always be ended, so a downgrade never leaves one hanging. Skipped
// without a database.

func callShift(t *testing.T, q *store.Queries, ws, user uuid.UUID, role string, h http.HandlerFunc, method, body string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, "/api/v1/shifts", strings.NewReader(body))
	ctx := context.WithValue(req.Context(), middleware.WorkspaceIDKey, ws)
	ctx = context.WithValue(ctx, middleware.UserIDKey, user)
	ctx = context.WithValue(ctx, middleware.WorkspaceRoleKey, role)
	rec := httptest.NewRecorder()
	h(rec, req.WithContext(ctx))
	return rec
}

func TestShiftGate(t *testing.T) {
	q, pool, done := shiftTestPool(t)
	defer done()
	for _, tc := range []struct {
		plan    string
		allowed bool
	}{{"free", false}, {"starter", false}, {"pro", true}} {
		t.Run(tc.plan, func(t *testing.T) {
			f, cleanup := makeShiftFixture(t, pool, "Asia/Jakarta")
			defer cleanup()
			_, err := pool.Exec(context.Background(), `UPDATE workspaces SET plan = $2 WHERE id = $1`, f.ws, tc.plan)
			require.NoError(t, err)
			h := &ShiftHandlers{Queries: q, Pool: pool}

			in := callShift(t, q, f.ws, f.cgA, "caregiver", HandlerFunc(h.handleCheckIn).Wrap(), http.MethodPost, `{}`)
			list := callShift(t, q, f.ws, f.owner, "owner", HandlerFunc(h.handleListShifts).Wrap(), http.MethodGet, "")
			if tc.allowed {
				require.Equal(t, http.StatusCreated, in.Code, in.Body.String())
				require.Equal(t, http.StatusOK, list.Code, list.Body.String())
				return
			}
			for _, w := range []*httptest.ResponseRecorder{in, list} {
				require.Equal(t, http.StatusForbidden, w.Code, w.Body.String())
				require.Contains(t, w.Body.String(), "upgrade_required")
			}
		})
	}
}

func TestShiftGate_OpenShiftCanClose(t *testing.T) {
	q, pool, done := shiftTestPool(t)
	defer done()
	f, cleanup := makeShiftFixture(t, pool, "Asia/Jakarta")
	defer cleanup()
	h := &ShiftHandlers{Queries: q, Pool: pool}
	in := callShift(t, q, f.ws, f.cgA, "caregiver", HandlerFunc(h.handleCheckIn).Wrap(), http.MethodPost, `{}`)
	require.Equal(t, http.StatusCreated, in.Code, in.Body.String())

	_, err := pool.Exec(context.Background(), `UPDATE workspaces SET plan = 'starter' WHERE id = $1`, f.ws)
	require.NoError(t, err)
	active := callShift(t, q, f.ws, f.cgA, "caregiver", HandlerFunc(h.handleGetActiveShift).Wrap(), http.MethodGet, "")
	require.Equal(t, http.StatusOK, active.Code, active.Body.String())
	out := callShift(t, q, f.ws, f.cgA, "caregiver", HandlerFunc(h.handleCheckOut).Wrap(), http.MethodPost, `{}`)
	require.Equal(t, http.StatusOK, out.Code, out.Body.String())
	again := callShift(t, q, f.ws, f.cgA, "caregiver", HandlerFunc(h.handleCheckIn).Wrap(), http.MethodPost, `{}`)
	require.Equal(t, http.StatusForbidden, again.Code)
}
