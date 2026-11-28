package http

import (
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/stretchr/testify/require"

	store "github.com/sicecep/carelog/internal/store/generated"
)

// is_summary must reach the client from both the create/list mapper and the
// timeline mapper: Hari Ini reads it for "Ringkasan akhir hari · Sudah diisi".
func TestEntryResponse_IsSummary(t *testing.T) {
	cases := []struct {
		name      string
		isSummary bool
	}{
		{name: "regular entry", isSummary: false},
		{name: "day-end summary entry", isSummary: true},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			created := toEntryResponse(store.ReportEntry{
				ID:        uuid.New(),
				ReportID:  uuid.New(),
				Category:  "meal",
				IsSummary: tc.isSummary,
			}, uuid.New(), "Sari", "caregiver")
			require.Equal(t, tc.isSummary, created.IsSummary)

			timeline := toTimelineEntryResponse(
				uuid.New(), uuid.New(), "meal",
				pgtype.Text{}, pgtype.Text{}, pgtype.Numeric{}, nil, nil,
				pgtype.Timestamptz{}, pgtype.Timestamptz{},
				tc.isSummary,
				uuid.New(), "Sari", "caregiver",
			)
			require.Equal(t, tc.isSummary, timeline.IsSummary)
		})
	}
}
