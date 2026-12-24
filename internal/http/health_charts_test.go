package http

import (
	"net/http"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
)

// Bad input answers 400 before the service reaches the database (the
// router's service has no Queries, so a database call would panic).
func TestHealthChartRoutes_Validation(t *testing.T) {
	tests := []struct{ name, method, path, field string }{
		{"unknown metric", http.MethodGet, "/health/charts?metric=pulse&range=7", "metric"},
		{"unknown range", http.MethodGet, "/health/charts?metric=weight&range=14", "range"},
		{"range without metric", http.MethodGet, "/health/charts?range=7", "metric"},
		{"all for blood pressure", http.MethodGet, "/health/charts?metric=blood_pressure&range=all", "range"},
		{"bad measurement ID", http.MethodDelete, "/health/measurements/nope", "measurement_id"},
		{"summary without dates", http.MethodGet, "/health/summary?sections=card", "from"},
		{"summary with a bad date", http.MethodGet, "/health/summary?from=2026-12-01&to=24-12-2026&sections=card", "to"},
		{"summary without sections", http.MethodGet, "/health/summary?from=2026-12-01&to=2026-12-24", "sections"},
		{"summary with a bad insurance flag", http.MethodGet, "/health/summary?from=2026-12-01&to=2026-12-24&sections=card&insurance=yes", "insurance"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			w := serveHealth(t, "owner", tc.method, tc.path, "")
			require.Equal(t, http.StatusBadRequest, w.Code, w.Body.String())
			require.Contains(t, w.Body.String(), `"message":"`+tc.field+`: `)
			require.Equal(t, "no-store", w.Header().Get("Cache-Control"))
		})
	}
}

// Writes and the summary are refused for caregivers and viewers before the
// database is touched.
func TestHealthChartRoutes_RoleGuards(t *testing.T) {
	for _, role := range []string{"caregiver", "viewer"} {
		for _, tc := range []struct{ method, path, body string }{
			{http.MethodPost, "/health/measurements", `{"measured_on":"2026-12-01","weight_kg":60}`},
			{http.MethodDelete, "/health/measurements/" + uuid.NewString(), ""},
			{http.MethodGet, "/health/summary?from=2026-12-01&to=2026-12-24&sections=card", ""},
		} {
			t.Run(role+" "+tc.method+" "+tc.path, func(t *testing.T) {
				w := serveHealth(t, role, tc.method, tc.path, tc.body)
				require.Equal(t, http.StatusForbidden, w.Code, w.Body.String())
			})
		}
	}
}
