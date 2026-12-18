package service

import (
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/stretchr/testify/require"

	store "github.com/sicecep/carelog/internal/store/generated"
)

func TestCheckEntryChange(t *testing.T) {
	author := uuid.New()
	now := time.Date(2026, 12, 3, 7, 0, 0, 0, time.UTC)
	day := func(d time.Time) pgtype.Date { return pgtype.Date{Time: d, Valid: true} }
	today := day(time.Date(2026, 12, 3, 0, 0, 0, 0, time.UTC))
	yesterday := day(time.Date(2026, 12, 2, 0, 0, 0, 0, time.UTC))

	tests := []struct {
		name    string
		row     store.GetReportEntryForEditRow
		caller  uuid.UUID
		editing bool
		want    error
	}{
		{"author edits today's entry", store.GetReportEntryForEditRow{ContributorID: author, ReportDate: today}, author, true, nil},
		{"author deletes today's entry", store.GetReportEntryForEditRow{ContributorID: author, ReportDate: today}, author, false, nil},
		{"someone else is refused", store.GetReportEntryForEditRow{ContributorID: author, ReportDate: today}, uuid.New(), true, ErrNotEntryAuthor{}},
		{"yesterday is locked", store.GetReportEntryForEditRow{ContributorID: author, ReportDate: yesterday}, author, false, ErrEntryLocked{}},
		{"summary entry can't be edited", store.GetReportEntryForEditRow{ContributorID: author, ReportDate: today, IsSummary: true}, author, true, ErrEntryLocked{}},
		{"summary entry can be deleted", store.GetReportEntryForEditRow{ContributorID: author, ReportDate: today, IsSummary: true}, author, false, nil},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			err := checkEntryChange(tc.row, tc.caller, now, time.UTC, tc.editing)
			if tc.want == nil {
				require.NoError(t, err)
				return
			}
			require.IsType(t, tc.want, err)
		})
	}
}
