package service_test

import (
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/sicecep/carelog/internal/domain"
	"github.com/sicecep/carelog/internal/service"
)

// PRD §6.12: only the owner writes; owner and caregiver read; viewers and
// unknown roles see nothing.
func TestCanAccessHealth(t *testing.T) {
	sections := []service.HealthSection{
		service.HealthSectionOverview, service.HealthSectionCard, service.HealthSectionVaccines,
	}
	roles := []domain.Role{domain.RoleOwner, domain.RoleCaregiver, domain.RoleViewer, "", "admin"}
	for _, role := range roles {
		for _, section := range sections {
			for _, write := range []bool{false, true} {
				want := role == domain.RoleOwner || (role == domain.RoleCaregiver && !write)
				got := service.CanAccessHealth(role, section, write)
				require.Equal(t, want, got, "role=%q section=%q write=%v", role, section, write)
			}
		}
	}
	require.False(t, service.CanAccessHealth(domain.RoleOwner, "medications", false), "unknown section")
}
