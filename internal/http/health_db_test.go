package http

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/sicecep/carelog/internal/healthcrypto"
	"github.com/sicecep/carelog/internal/http/middleware"
	"github.com/sicecep/carelog/internal/service"
)

// These run through RegisterRecipientRoutes, so they also prove the health
// routes sit behind RequireAssignmentAccess. Skipped without a database.

type healthHTTPFixture struct {
	router    http.Handler
	recipient uuid.UUID
}

// newHealthHTTPFixture mounts the real recipient group for one user with
// the given role in a fresh workspace with one recipient.
func newHealthHTTPFixture(t *testing.T, role string) healthHTTPFixture {
	t.Helper()
	q, pool, done := shiftTestPool(t)
	t.Cleanup(done)
	ctx := context.Background()

	var ws, user, rid uuid.UUID
	require.NoError(t, pool.QueryRow(ctx, `INSERT INTO workspaces (name) VALUES ('Health HTTP') RETURNING id`).Scan(&ws))
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `DELETE FROM workspaces WHERE id=$1`, ws) })
	require.NoError(t, pool.QueryRow(ctx,
		`INSERT INTO users (email) VALUES ('health-'||gen_random_uuid()||'@test.invalid') RETURNING id`).Scan(&user))
	t.Cleanup(func() { _, _ = pool.Exec(ctx, `DELETE FROM users WHERE id=$1`, user) })
	_, err := pool.Exec(ctx, `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ($1,$2,$3)`, ws, user, role)
	require.NoError(t, err)
	require.NoError(t, pool.QueryRow(ctx,
		`INSERT INTO care_recipients (workspace_id, full_name, care_type) VALUES ($1,'Oma','elderly') RETURNING id`, ws).Scan(&rid))

	key := make([]byte, 32)
	_, err = rand.Read(key)
	require.NoError(t, err)
	keys, err := healthcrypto.ParseKeys("t1:" + base64.StdEncoding.EncodeToString(key))
	require.NoError(t, err)
	cipher, err := healthcrypto.New(keys)
	require.NoError(t, err)

	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			c := context.WithValue(req.Context(), middleware.WorkspaceIDKey, ws)
			c = context.WithValue(c, middleware.UserIDKey, user)
			c = context.WithValue(c, middleware.WorkspaceRoleKey, role)
			next.ServeHTTP(w, req.WithContext(c))
		})
	})
	RegisterRecipientRoutes(r, &RecipientHandlers{
		Queries: q,
		Pool:    pool,
		Health:  &HealthHandlers{Service: &service.HealthService{Queries: q, Cipher: cipher, Now: time.Now}},
	})
	return healthHTTPFixture{router: r, recipient: rid}
}

func (f healthHTTPFixture) do(t *testing.T, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	req := httptest.NewRequest(method, "/recipients/"+f.recipient.String()+path, strings.NewReader(body))
	f.router.ServeHTTP(w, req)
	return w
}

func TestHealthHTTP_CardVersionRoundTrip(t *testing.T) {
	f := newHealthHTTPFixture(t, "owner")

	w := f.do(t, http.MethodGet, "/health/card", "")
	require.Equal(t, http.StatusOK, w.Code)
	require.JSONEq(t, `{"data":null}`, w.Body.String(), "no card yet is an explicit null")

	require.Equal(t, http.StatusNoContent, f.do(t, http.MethodPost, "/health/consent", "").Code)

	save := func(expected string) *httptest.ResponseRecorder {
		return f.do(t, http.MethodPut, "/health/card",
			`{"allergy_status":"listed","allergies":[{"name":"Penisilin"}],"expected_version":`+expected+`}`)
	}
	version := func(w *httptest.ResponseRecorder) string {
		var env struct {
			Data struct {
				Version string `json:"version"`
			} `json:"data"`
		}
		require.NoError(t, json.Unmarshal(w.Body.Bytes(), &env))
		require.NotEmpty(t, env.Data.Version)
		return `"` + env.Data.Version + `"`
	}

	w = save("null")
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	v1 := version(w)

	// The version from GET works as-is for the next save.
	w = f.do(t, http.MethodGet, "/health/card", "")
	require.Equal(t, http.StatusOK, w.Code)
	require.Equal(t, v1, version(w))
	w = save(v1)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	v2 := version(w)

	w = save(v1)
	require.Equal(t, http.StatusConflict, w.Code)
	require.Contains(t, w.Body.String(), "health_card_changed")

	require.Equal(t, http.StatusOK, save(v2).Code)
	require.Equal(t, http.StatusBadRequest, save(`"yesterday"`).Code)
}

// An unassigned caregiver in the same workspace is stopped by
// RequireAssignmentAccess before any health handler runs.
func TestHealthHTTP_UnassignedCaregiver(t *testing.T) {
	f := newHealthHTTPFixture(t, "caregiver")
	for _, path := range []string{"/health", "/health/card", "/health/vaccinations"} {
		w := f.do(t, http.MethodGet, path, "")
		require.Equal(t, http.StatusForbidden, w.Code, path)
		require.Contains(t, w.Body.String(), "no_assignment", path)
	}
}

