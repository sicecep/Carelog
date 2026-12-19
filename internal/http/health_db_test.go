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
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/stretchr/testify/require"

	"github.com/sicecep/carelog/internal/healthcrypto"
	"github.com/sicecep/carelog/internal/http/middleware"
	"github.com/sicecep/carelog/internal/media"
	"github.com/sicecep/carelog/internal/service"
)

// These run through RegisterRecipientRoutes, so they also prove the health
// routes sit behind RequireAssignmentAccess. Skipped without a database.

type healthHTTPFixture struct {
	router    http.Handler
	recipient uuid.UUID
	pool      *pgxpool.Pool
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
		Health: &HealthHandlers{Service: &service.HealthService{
			Queries: q, Pool: pool, Cipher: cipher, Files: media.NewDevPrivateStore(), Now: time.Now,
		}},
	})
	return healthHTTPFixture{router: r, recipient: rid, pool: pool}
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
	for _, path := range []string{"/health", "/health/card", "/health/vaccinations", "/health/medications", "/health/doses"} {
		w := f.do(t, http.MethodGet, path, "")
		require.Equal(t, http.StatusForbidden, w.Code, path)
		require.Contains(t, w.Body.String(), "no_assignment", path)
	}
}

// Archiving pauses the medication plans in the same transaction, and
// restoring continues them.
func TestHealthHTTP_ArchivePausesMedication(t *testing.T) {
	f := newHealthHTTPFixture(t, "owner")
	ctx := context.Background()
	require.Equal(t, http.StatusNoContent, f.do(t, http.MethodPost, "/health/consent", "").Code)
	w := f.do(t, http.MethodPost, "/health/medications", `{"name":"Obat tensi","dose_text":"1 tablet","times":["07:00"]}`)
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())

	require.Equal(t, http.StatusOK, f.do(t, http.MethodDelete, "", "").Code)
	var paused int
	require.NoError(t, f.pool.QueryRow(ctx,
		`SELECT count(*) FROM medication_plans WHERE recipient_id = $1 AND paused_by_archive AND effective_until IS NOT NULL`,
		f.recipient).Scan(&paused))
	require.Equal(t, 1, paused)

	require.Equal(t, http.StatusOK, f.do(t, http.MethodPost, "/reactivate", "").Code)
	var open int
	require.NoError(t, f.pool.QueryRow(ctx,
		`SELECT count(*) FROM medication_plans WHERE recipient_id = $1 AND effective_until IS NULL AND replaces_id IS NOT NULL`,
		f.recipient).Scan(&open))
	require.Equal(t, 1, open)
}

// The second tap on a dose gets 409 with who recorded it first.
func TestHealthHTTP_DoseAlreadyRecorded(t *testing.T) {
	f := newHealthHTTPFixture(t, "owner")
	ctx := context.Background()
	_, err := f.pool.Exec(ctx,
		`UPDATE users SET full_name = 'Bu Owner' WHERE id IN (
		   SELECT m.user_id FROM workspace_members m JOIN care_recipients r ON r.workspace_id = m.workspace_id WHERE r.id = $1)`,
		f.recipient)
	require.NoError(t, err)
	var planID uuid.UUID
	var due time.Time
	require.NoError(t, f.pool.QueryRow(ctx,
		`INSERT INTO medication_plans (workspace_id, recipient_id, name, dose_text, times, effective_from)
		 SELECT workspace_id, id, 'Obat tensi', '1 tablet',
		        ARRAY[date_trunc('minute', now() AT TIME ZONE 'Asia/Jakarta')::time], now() - interval '1 day'
		 FROM care_recipients WHERE id = $1
		 RETURNING id, date_trunc('minute', now())`, f.recipient).Scan(&planID, &due))
	body := `{"plan_id":"` + planID.String() + `","due_at":"` + due.UTC().Format(time.RFC3339) + `","status":"given"}`

	w := f.do(t, http.MethodPost, "/health/doses", body)
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
	require.Contains(t, w.Body.String(), `"status":"given"`)

	w = f.do(t, http.MethodPost, "/health/doses", body)
	require.Equal(t, http.StatusConflict, w.Code, w.Body.String())
	var env struct {
		Error struct {
			Code    string         `json:"code"`
			Details map[string]any `json:"details"`
		} `json:"error"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &env))
	require.Equal(t, "dose_already_recorded", env.Error.Code)
	require.Equal(t, "Bu Owner", env.Error.Details["recorded_by_name"])
	require.NotEmpty(t, env.Error.Details["recorded_at"])

	w = f.do(t, http.MethodGet, "/health/doses", "")
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	require.Contains(t, w.Body.String(), `"recorded_by":{"id":`)
}

func (f healthHTTPFixture) photo(t *testing.T, path string) *httptest.ResponseRecorder {
	t.Helper()
	body, ct := photoForm(t, jpegBytes)
	w := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, "/recipients/"+f.recipient.String()+path, body)
	req.Header.Set("Content-Type", ct)
	f.router.ServeHTTP(w, req)
	return w
}

func dataID(t *testing.T, w *httptest.ResponseRecorder) string {
	t.Helper()
	var env struct {
		Data struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	require.NoError(t, json.Unmarshal(w.Body.Bytes(), &env))
	require.NotEmpty(t, env.Data.ID)
	return env.Data.ID
}

// HRC-004: the owner keeps a visit with photos, edits and deletes it.
func TestHealthVisitRoutes_OwnerRoundTrip(t *testing.T) {
	f := newHealthHTTPFixture(t, "owner")
	require.Equal(t, http.StatusNoContent, f.do(t, http.MethodPost, "/health/consent", "").Code)

	w := f.do(t, http.MethodPost, "/health/visits", visitBody)
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
	require.Equal(t, "no-store", w.Header().Get("Cache-Control"))
	visit := dataID(t, w)

	w = f.photo(t, "/health/visits/"+visit+"/files")
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
	file := dataID(t, w)
	require.Contains(t, w.Body.String(), "ik-s=")

	w = f.do(t, http.MethodGet, "/health/visits", "")
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	require.Contains(t, w.Body.String(), "Kontrol pascastroke")
	require.Contains(t, w.Body.String(), file)
	require.NotContains(t, w.Body.String(), "dev-", "the provider file ID stays server-side")

	w = f.do(t, http.MethodPatch, "/health/visits/"+visit, `{"visited_on":"2026-11-23","reason":"Kontrol rutin"}`)
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	require.Contains(t, w.Body.String(), "Kontrol rutin")

	require.Equal(t, http.StatusNoContent, f.do(t, http.MethodDelete, "/health/files/"+file, "").Code)
	require.Equal(t, http.StatusNotFound, f.do(t, http.MethodDelete, "/health/files/"+file, "").Code)
	require.Equal(t, http.StatusNotFound, f.do(t, http.MethodDelete, "/health/files/"+uuid.NewString(), "").Code)
	require.Equal(t, http.StatusNoContent, f.do(t, http.MethodDelete, "/health/visits/"+visit, "").Code)
	require.Equal(t, http.StatusNotFound, f.do(t, http.MethodDelete, "/health/visits/"+visit, "").Code)
	_, _ = f.pool.Exec(context.Background(), `DELETE FROM health_file_deletions WHERE provider_file_id LIKE 'dev-%'`)
}

// HRC-003 (6): a vaccine record holds at most five photos.
func TestHealthVisitRoutes_VaccinePhotoLimit(t *testing.T) {
	f := newHealthHTTPFixture(t, "owner")
	require.Equal(t, http.StatusNoContent, f.do(t, http.MethodPost, "/health/consent", "").Code)
	w := f.do(t, http.MethodPost, "/health/vaccinations", `{"vaccine_name":"BCG","given_on":"2024"}`)
	require.Equal(t, http.StatusCreated, w.Code, w.Body.String())
	path := "/health/vaccinations/" + dataID(t, w) + "/files"
	for i := 0; i < service.MaxVaccinationPhotos; i++ {
		require.Equal(t, http.StatusCreated, f.photo(t, path).Code)
	}
	w = f.photo(t, path)
	require.Equal(t, http.StatusConflict, w.Code, w.Body.String())
	require.Contains(t, w.Body.String(), "health_file_limit")
	require.Equal(t, http.StatusNotFound, f.photo(t, "/health/vaccinations/"+uuid.NewString()+"/files").Code)
}
