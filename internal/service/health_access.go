package service

import (
	"context"
	"errors"
	"fmt"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/sicecep/carelog/internal/domain"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// HealthSection is a part of the health tab with its own access rule
// (PRD §6.12 access table).
type HealthSection string

const (
	HealthSectionOverview HealthSection = "overview"
	HealthSectionCard     HealthSection = "card"
	HealthSectionVaccines HealthSection = "vaccines"
	// HealthSectionMedication covers plans; recording a dose is CanRecordDose.
	HealthSectionMedication HealthSection = "medication"
	// HealthSectionVisits is doctor visits and their photos: owner only
	// (HRC-004 (5), confirmed 2026-12-18).
	HealthSectionVisits HealthSection = "visits"
	// HealthSectionCharts is growth and vitals charts: every role that sees
	// the recipient reads them; only the owner adds measurements.
	HealthSectionCharts HealthSection = "charts"
	// HealthSectionSummary is the health summary for the doctor: owner only,
	// read only (nothing is stored).
	HealthSectionSummary HealthSection = "summary"
)

// CanAccessHealth is the single access rule for health data (RFC §21.4,
// PRD §6.12 table): the owner reads and writes, a caregiver reads, and a
// viewer reads only charts. Visits and the summary are the owner's alone.
// Caregivers additionally pass RequireAssignmentAccess in the router.
func CanAccessHealth(role domain.Role, section HealthSection, write bool) bool {
	switch section {
	case HealthSectionVisits:
		return role == domain.RoleOwner
	case HealthSectionSummary:
		return role == domain.RoleOwner && !write
	case HealthSectionCharts:
		if write {
			return role == domain.RoleOwner
		}
		return role == domain.RoleOwner || role == domain.RoleCaregiver || role == domain.RoleViewer
	}
	switch section {
	case HealthSectionOverview, HealthSectionCard, HealthSectionVaccines, HealthSectionMedication:
	default:
		return false
	}
	switch role {
	case domain.RoleOwner:
		return true
	case domain.RoleCaregiver:
		return !write
	default:
		return false
	}
}

// CanRecordDose reports whether role may record a medication dose: the
// owner and caregivers, who give the medicine (PRD §6.12 access table).
func CanRecordDose(role domain.Role) bool {
	return role == domain.RoleOwner || role == domain.RoleCaregiver
}

// healthError is a comparable typed error, so errors.Is matches the
// package-level values and mapError picks up the HTTP mapping.
type healthError struct {
	code, message string
	status        int
}

func (e healthError) Error() string   { return "health: " + e.code }
func (e healthError) Code() string    { return e.code }
func (e healthError) Message() string { return e.message }
func (e healthError) Status() int     { return e.status }

var (
	ErrHealthForbidden       error = healthError{"forbidden", "You do not have access to this health data.", 403}
	ErrHealthConsentRequired error = healthError{"health_consent_required", "Agree to the health data terms first.", 409}
	ErrHealthCardChanged     error = healthError{"health_card_changed", "The health card was changed on another device. Reload to see the latest version.", 409}
	ErrHealthCardUnreadable  error = healthError{"health_card_unreadable", "The health card cannot be read right now.", 500}
	ErrHealthUnavailable     error = healthError{"health_unavailable", "Health records are not available on this server.", 503}
)

// HealthActor is who is asking, for which recipient, in which workspace.
type HealthActor struct {
	WorkspaceID, RecipientID, UserID uuid.UUID
	Role                             domain.Role
}

// requireRecipient checks the recipient belongs to the actor's workspace.
// RequireAssignmentAccess lets owners through without this check, so every
// health method must make it. Writes also need an active recipient.
func requireRecipient(ctx context.Context, q *store.Queries, a HealthActor, write bool) (store.CareRecipient, error) {
	r, err := q.GetCareRecipient(ctx, store.GetCareRecipientParams{ID: a.RecipientID, WorkspaceID: a.WorkspaceID})
	if errors.Is(err, pgx.ErrNoRows) {
		return store.CareRecipient{}, ErrRecipientNotFound
	}
	if err != nil {
		return store.CareRecipient{}, fmt.Errorf("get recipient: %w", err)
	}
	if write && !r.IsActive {
		return store.CareRecipient{}, ErrRecipientNotFound
	}
	return r, nil
}

// requireConsent refuses writes until the owner has accepted the current
// consent version for this recipient.
func requireConsent(ctx context.Context, q *store.Queries, a HealthActor) error {
	ok, err := q.HasHealthConsent(ctx, store.HasHealthConsentParams{
		WorkspaceID: a.WorkspaceID, RecipientID: a.RecipientID, Version: domain.HealthConsentVersion,
	})
	if err != nil {
		return fmt.Errorf("check health consent: %w", err)
	}
	if !ok {
		return ErrHealthConsentRequired
	}
	return nil
}

// healthRecordsAllowed reports whether the workspace's plan includes the
// health records beyond allergies and emergency contacts (plan gating,
// 2026-12-24). It reads the plan on every call, so an upgrade applies on
// the next request. Unknown plans fail open, like EnforceHistoryAccess.
func (s *HealthService) healthRecordsAllowed(ctx context.Context, workspaceID uuid.UUID) (bool, error) {
	ws, err := s.Queries.GetWorkspace(ctx, workspaceID)
	if err != nil {
		return false, fmt.Errorf("get workspace: %w", err)
	}
	limit, known := domain.LimitsFor(domain.Plan(ws.Plan))
	return !known || limit.HealthRecords, nil
}

// requireHealthRecords refuses the medication schedule, vaccines and doctor
// visits on a plan without them.
func (s *HealthService) requireHealthRecords(ctx context.Context, a HealthActor) error {
	ok, err := s.healthRecordsAllowed(ctx, a.WorkspaceID)
	if err != nil {
		return err
	}
	if !ok {
		return ErrUpgradeRequired{Limit: "health_records"}
	}
	return nil
}
