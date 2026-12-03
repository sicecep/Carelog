package service

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"

	"github.com/sicecep/carelog/internal/domain"
)

// Since AcknowledgeIncident relies on Queries, I'll need a mock or test against a real DB.
// The existing recipient_test.go uses package service. Assuming it has access to a test-db
// via some setup I don't see yet. I will write a simple unit test for the business logic
// of AcknowledgeIncident assuming the `q` interface is satisfied.

func TestAcknowledgeIncident_Validation(t *testing.T) {
	t.Run("non-owner cannot acknowledge", func(t *testing.T) {
		_, err := AcknowledgeIncident(
			context.Background(),
			nil, // q
			uuid.New(),
			uuid.New(),
			uuid.New(),
			string(domain.RoleCaregiver),
			nil,
		)
		require.ErrorAs(t, err, &ErrNotOwner{})
	})

	t.Run("comment too long fails", func(t *testing.T) {
		comment := string(make([]byte, 501))
		_, err := AcknowledgeIncident(
			context.Background(),
			nil, // q
			uuid.New(),
			uuid.New(),
			uuid.New(),
			string(domain.RoleOwner),
			&comment,
		)
		require.Error(t, err)
		require.Contains(t, err.Error(), "must be at most 500 characters")
	})
}

func TestIncidentInput_DescriptionMinBySeverity(t *testing.T) {
	tests := []struct {
		name        string
		severity    domain.Severity
		description string
		wantErr     bool
	}{
		{"low needs 20", domain.SeverityLow, "Rewel terus seharian", false},
		{"low rejects 19", domain.SeverityLow, "Rewel terus seharia", true},
		{"medium rejects short", domain.SeverityMedium, "Jatuh", true},
		{"high accepts 5", domain.SeverityHigh, "Jatuh", false},
		{"emergency accepts 5", domain.SeverityEmergency, "Kejang", false},
		{"emergency rejects 4", domain.SeverityEmergency, "Ayo!", true},
		{"spaces don't count", domain.SeverityEmergency, "  ab  ", true},
		{"max still applies", domain.SeverityEmergency, strings.Repeat("a", domain.IncidentDescriptionMax+1), true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			err := IncidentInput{
				Type:        domain.IncidentTypeFall,
				Severity:    tc.severity,
				Description: tc.description,
				OccurredAt:  time.Now(),
			}.Validate()
			var verr ErrValidation
			hasDescErr := errors.As(err, &verr) && slices.ContainsFunc(verr.Errors, func(e RecipientError) bool {
				return e.Field == "description"
			})
			require.Equal(t, tc.wantErr, hasDescErr, "err=%v", err)
		})
	}
}
