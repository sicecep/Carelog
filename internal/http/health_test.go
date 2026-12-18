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
	"github.com/sicecep/carelog/internal/service"
)

// healthRouter mounts the health routes with the context the auth and
// workspace middleware would set. Queries is nil, so any request that
// reached the database would panic and fail the test.
func healthRouter(role string) http.Handler {
	r := chi.NewRouter()
	r.Use(func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			ctx := context.WithValue(req.Context(), middleware.WorkspaceIDKey, uuid.New())
			ctx = context.WithValue(ctx, middleware.UserIDKey, uuid.New())
			if role != "" {
				ctx = context.WithValue(ctx, middleware.WorkspaceRoleKey, role)
			}
			next.ServeHTTP(w, req.WithContext(ctx))
		})
	})
	r.Route("/recipients/{recipientID}", func(r chi.Router) {
		registerHealthRoutes(r, &HealthHandlers{Service: &service.HealthService{}})
	})
	return r
}

func serveHealth(t *testing.T, role, method, path, body string) *httptest.ResponseRecorder {
	t.Helper()
	w := httptest.NewRecorder()
	req := httptest.NewRequest(method, "/recipients/"+uuid.New().String()+path, strings.NewReader(body))
	healthRouter(role).ServeHTTP(w, req)
	return w
}

const vaccineBody = `{"vaccine_name":"BCG","given_on":"2024"}`

const cardBody = `{"allergy_status":"none","expected_updated_at":null}`

// PRD §6.12: only the owner writes; viewers read nothing. Every refusal
// happens before the database is touched.
func TestHealthRoutes_RoleGuards(t *testing.T) {
	tests := []struct {
		role, method, path, body string
	}{
		{"caregiver", http.MethodPut, "/health/card", cardBody},
		{"viewer", http.MethodPut, "/health/card", cardBody},
		{"caregiver", http.MethodPost, "/health/consent", ""},
		{"viewer", http.MethodPost, "/health/consent", ""},
		{"viewer", http.MethodGet, "/health", ""},
		{"viewer", http.MethodGet, "/health/card", ""},
		{"", http.MethodGet, "/health/card", ""},
		{"viewer", http.MethodGet, "/health/vaccinations", ""},
		{"caregiver", http.MethodPost, "/health/vaccinations", vaccineBody},
		{"caregiver", http.MethodPatch, "/health/vaccinations/" + uuid.NewString(), vaccineBody},
		{"caregiver", http.MethodDelete, "/health/vaccinations/" + uuid.NewString(), ""},
		{"viewer", http.MethodPost, "/health/vaccinations", vaccineBody},
	}
	for _, tc := range tests {
		t.Run(tc.role+" "+tc.method+" "+tc.path, func(t *testing.T) {
			w := serveHealth(t, tc.role, tc.method, tc.path, tc.body)
			require.Equal(t, http.StatusForbidden, w.Code, w.Body.String())
			require.Contains(t, w.Body.String(), `"code":"forbidden"`)
			require.Equal(t, "no-store", w.Header().Get("Cache-Control"))
		})
	}
}

// Without HEALTH_DATA_KEYS (development only) the card and overview answer
// 503 instead of storing or showing anything unencrypted.
func TestHealthRoutes_NoCipherIs503(t *testing.T) {
	for _, tc := range []struct{ role, method, path, body string }{
		{"owner", http.MethodGet, "/health", ""},
		{"owner", http.MethodGet, "/health/card", ""},
		{"owner", http.MethodPut, "/health/card", cardBody},
		{"caregiver", http.MethodGet, "/health/card", ""},
	} {
		t.Run(tc.role+" "+tc.method+" "+tc.path, func(t *testing.T) {
			w := serveHealth(t, tc.role, tc.method, tc.path, tc.body)
			require.Equal(t, http.StatusServiceUnavailable, w.Code, w.Body.String())
			require.Contains(t, w.Body.String(), `"code":"health_unavailable"`)
			require.Equal(t, "no-store", w.Header().Get("Cache-Control"))
		})
	}
}

func TestHealthRoutes_BadBody(t *testing.T) {
	w := serveHealth(t, "owner", http.MethodPut, "/health/card", `{"allergy_status":`)
	require.Equal(t, http.StatusBadRequest, w.Code)

	big := `{"other_notes":"` + strings.Repeat("x", maxHealthBodyBytes) + `"}`
	w = serveHealth(t, "owner", http.MethodPut, "/health/card", big)
	require.Equal(t, http.StatusBadRequest, w.Code)
	require.Contains(t, w.Body.String(), "too large")
	require.NotContains(t, w.Body.String(), "xxxx", "never echo the body")
}
