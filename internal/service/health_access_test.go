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
		service.HealthSectionMedication,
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
	require.False(t, service.CanAccessHealth(domain.RoleOwner, "nope", false), "unknown section")
}

// HRC-004 (5), confirmed 2026-12-18: doctor visits are the owner's alone.
func TestCanAccessHealth_Visits(t *testing.T) {
	for _, role := range []domain.Role{domain.RoleOwner, domain.RoleCaregiver, domain.RoleViewer, ""} {
		for _, write := range []bool{false, true} {
			got := service.CanAccessHealth(role, service.HealthSectionVisits, write)
			require.Equal(t, role == domain.RoleOwner, got, "role=%q write=%v", role, write)
		}
	}
}

// HRC-002: owner and assigned caregiver record doses; nobody else does.
func TestCanRecordDose(t *testing.T) {
	for _, tc := range []struct {
		role domain.Role
		want bool
	}{
		{domain.RoleOwner, true},
		{domain.RoleCaregiver, true},
		{domain.RoleViewer, false},
		{"", false},
		{"admin", false},
	} {
		require.Equal(t, tc.want, service.CanRecordDose(tc.role), "role=%q", tc.role)
	}
}

// PRD §6.12: everyone who sees the recipient reads charts; only the owner
// adds measurements; the summary is the owner's.
func TestCanAccessHealth_Step4(t *testing.T) {
	for _, tc := range []struct {
		role                                 domain.Role
		chartsRead, chartsWrite, summaryRead bool
	}{
		{domain.RoleOwner, true, true, true},
		{domain.RoleCaregiver, true, false, false},
		{domain.RoleViewer, true, false, false},
		{"", false, false, false},
		{"admin", false, false, false},
	} {
		require.Equal(t, tc.chartsRead, service.CanAccessHealth(tc.role, service.HealthSectionCharts, false), "role=%q charts read", tc.role)
		require.Equal(t, tc.chartsWrite, service.CanAccessHealth(tc.role, service.HealthSectionCharts, true), "role=%q charts write", tc.role)
		require.Equal(t, tc.summaryRead, service.CanAccessHealth(tc.role, service.HealthSectionSummary, false), "role=%q summary", tc.role)
		require.False(t, service.CanAccessHealth(tc.role, service.HealthSectionSummary, true), "role=%q summary write", tc.role)
	}
}
