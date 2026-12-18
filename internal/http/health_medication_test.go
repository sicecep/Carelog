package http

import (
	"net/http"
	"testing"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
)

const doseBody = `{"plan_id":"00000000-0000-0000-0000-000000000001","due_at":"2027-01-04T13:00:00Z","status":"given"}`

const planBody = `{"name":"Obat tensi","dose_text":"1 tablet","times":["07:00"]}`

// PRD §6.12: the owner manages plans, a caregiver reads them, a viewer sees
// nothing. Every refusal happens before the database is touched.
func TestMedicationRoutes_RoleGuards(t *testing.T) {
	planPath := "/health/medications/" + uuid.NewString()
	tests := []struct {
		role, method, path, body string
	}{
		{"caregiver", http.MethodPost, "/health/medications", planBody},
		{"caregiver", http.MethodPut, planPath, planBody},
		{"caregiver", http.MethodPost, planPath + "/stop", ""},
		{"viewer", http.MethodGet, "/health/medications", ""},
		{"viewer", http.MethodPost, "/health/medications", planBody},
		{"", http.MethodGet, "/health/medications", ""},
		{"viewer", http.MethodGet, "/health/doses", ""},
		{"viewer", http.MethodPost, "/health/doses", doseBody},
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

func TestMedicationRoutes_BadPlanID(t *testing.T) {
	w := serveHealth(t, "owner", http.MethodPost, "/health/medications/nope/stop", "")
	require.Equal(t, http.StatusBadRequest, w.Code, w.Body.String())
}

func TestDoseRoutes_MalformedDueAt(t *testing.T) {
	w := serveHealth(t, "caregiver", http.MethodPost, "/health/doses",
		`{"plan_id":"00000000-0000-0000-0000-000000000001","due_at":"20.00","status":"given"}`)
	require.Equal(t, http.StatusBadRequest, w.Code, w.Body.String())
	require.Equal(t, "no-store", w.Header().Get("Cache-Control"))
}
