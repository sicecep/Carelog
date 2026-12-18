package service

import (
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/stretchr/testify/require"

	"github.com/sicecep/carelog/internal/domain"
	store "github.com/sicecep/carelog/internal/store/generated"
)

func mustLoc(t *testing.T, name string) *time.Location {
	t.Helper()
	loc, err := time.LoadLocation(name)
	require.NoError(t, err)
	return loc
}

func TestLocalDay(t *testing.T) {
	jakarta := mustLoc(t, "Asia/Jakarta")
	jayapura := mustLoc(t, "Asia/Jayapura")
	tests := []struct {
		name string
		at   string
		loc  *time.Location
		want string
	}{
		{"late UTC evening is the next Jakarta day", "2026-12-17T23:30:00Z", jakarta, "2026-12-18"},
		{"one second before Jakarta midnight", "2026-12-17T16:59:59Z", jakarta, "2026-12-17"},
		{"Jayapura is UTC+9", "2026-12-17T15:00:00Z", jayapura, "2026-12-18"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			at, err := time.Parse(time.RFC3339, tc.at)
			require.NoError(t, err)
			require.Equal(t, tc.want, LocalDay(at, tc.loc))
		})
	}
}

func TestValidateAddEntryInput_LocalDay(t *testing.T) {
	jakarta := mustLoc(t, "Asia/Jakarta")
	now := time.Date(2026, 12, 18, 1, 0, 0, 0, time.UTC) // 08.00 in Jakarta
	at := func(s string) *time.Time {
		v, err := time.Parse(time.RFC3339, s)
		require.NoError(t, err)
		return &v
	}
	tests := []struct {
		name       string
		occurredAt *time.Time
		ok         bool
	}{
		{"06.30 Jakarta is the same local day, though the UTC day before", at("2026-12-17T23:30:00Z"), true},
		{"23.59 Jakarta the day before is refused", at("2026-12-17T16:59:00Z"), false},
		{"the future is refused", at("2026-12-18T01:05:00Z"), false},
	}
	text := "x"
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			err := validateAddEntryInput(AddEntryInput{Category: domain.LogCategoryNote, ValueText: &text, OccurredAt: tc.occurredAt}, now, jakarta)
			if tc.ok {
				require.NoError(t, err)
			} else {
				require.Error(t, err)
			}
		})
	}
}

func TestCheckEntryChange_LocalDay(t *testing.T) {
	jakarta := mustLoc(t, "Asia/Jakarta")
	author := uuid.New()
	row := store.GetReportEntryForEditRow{
		ContributorID: author,
		ReportDate:    pgtype.Date{Time: time.Date(2026, 12, 18, 0, 0, 0, 0, time.UTC), Valid: true},
	}
	// 07.05 Jakarta on the 18th: still the UTC 18th, and the local 18th.
	require.NoError(t, checkEntryChange(row, author, time.Date(2026, 12, 18, 0, 5, 0, 0, time.UTC), jakarta, false))
	// 00.05 Jakarta on the 19th, though still the UTC 18th.
	require.IsType(t, ErrEntryLocked{}, checkEntryChange(row, author, time.Date(2026, 12, 18, 17, 5, 0, 0, time.UTC), jakarta, false))
}
