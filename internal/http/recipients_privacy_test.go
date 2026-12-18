package http

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/stretchr/testify/require"

	"github.com/sicecep/carelog/internal/http/middleware"
	"github.com/sicecep/carelog/internal/service"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// HRC-000: medical notes must not reach any client. Viewers are not allowed
// to read them, and no screen shows them.
func TestRecipientResponse_NeverContainsMedicalNotes(t *testing.T) {
	b, err := json.Marshal(toRecipientResponse(store.CareRecipient{
		MedicalNotes: pgtype.Text{String: "secret", Valid: true},
	}))
	require.NoError(t, err)
	require.NotContains(t, string(b), "medical_notes")
	require.NotContains(t, string(b), "secret")
}

// A missing recipient is the client's problem, not a server crash, also when
// the error arrives wrapped.
func TestRecipientNotFound_Is404(t *testing.T) {
	w := httptest.NewRecorder()
	mapError(w, httptest.NewRequest(http.MethodGet, "/", nil),
		fmt.Errorf("get recipient: %w", service.ErrRecipientNotFound))
	require.Equal(t, http.StatusNotFound, w.Code)
	require.Contains(t, w.Body.String(), "not_found")
}

// Text stored before HRC-000 stays in the database until it is moved to the
// health card. Editing a profile must not erase it.
func TestUpdateRecipient_KeepsStoredMedicalNotes(t *testing.T) {
	q, pool, done := shiftTestPool(t)
	defer done()
	ctx := context.Background()

	var ws, rec uuid.UUID
	require.NoError(t, pool.QueryRow(ctx,
		`INSERT INTO workspaces (name) VALUES ('Privacy') RETURNING id`).Scan(&ws))
	defer func() { _, _ = pool.Exec(ctx, `DELETE FROM workspaces WHERE id=$1`, ws) }()
	require.NoError(t, pool.QueryRow(ctx,
		`INSERT INTO care_recipients (workspace_id, full_name, care_type, medical_notes)
		 VALUES ($1, 'Aisyah', 'child', 'stored note') RETURNING id`, ws).Scan(&rec))

	r := httptest.NewRequest(http.MethodPatch, "/", strings.NewReader(`{"full_name":"Aisyah Putri","medical_notes":"overwrite"}`))
	rctx := chi.NewRouteContext()
	rctx.URLParams.Add("recipientID", rec.String())
	rc := context.WithValue(r.Context(), middleware.WorkspaceIDKey, ws)
	rc = context.WithValue(rc, middleware.WorkspaceRoleKey, "owner")
	rc = context.WithValue(rc, chi.RouteCtxKey, rctx)
	w := httptest.NewRecorder()
	h := &RecipientHandlers{Queries: q, Pool: pool}
	require.NoError(t, h.handleUpdateRecipient(w, r.WithContext(rc)))
	require.NotContains(t, w.Body.String(), "stored note")

	var name, note string
	require.NoError(t, pool.QueryRow(ctx,
		`SELECT full_name, medical_notes FROM care_recipients WHERE id=$1`, rec).Scan(&name, &note))
	require.Equal(t, "Aisyah Putri", name)
	require.Equal(t, "stored note", note)
}
