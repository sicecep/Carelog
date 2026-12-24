package service

import (
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
)

func intp(i int) *int { return &i }

func TestValidateTimelineExportRequest(t *testing.T) {
	today := time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC)
	tests := []struct {
		name        string
		from, to    string
		historyDays *int
		wantField   string
		wantMsg     string
	}{
		{name: "31 days on Pro", from: "2026-12-01", to: "2026-12-31", wantField: "to", wantMsg: "cannot be in the future"},
		{name: "1-24 Dec on Pro", from: "2026-12-01", to: "2026-12-24"},
		{name: "31 days exactly", from: "2026-11-01", to: "2026-12-01"},
		{name: "32 days", from: "2026-11-01", to: "2026-12-02", wantField: "to", wantMsg: "at most 31 days per file"},
		{name: "to in the future", from: "2026-12-20", to: "2026-12-25", wantField: "to", wantMsg: "cannot be in the future"},
		{name: "from after to", from: "2026-12-10", to: "2026-12-09", wantField: "from", wantMsg: "must not be after to"},
		{name: "Starter outside 90 days", from: "2026-09-25", to: "2026-10-01", historyDays: intp(90), wantField: "from", wantMsg: "at most 90 days back on this plan"},
		{name: "Starter at the edge", from: "2026-09-26", to: "2026-10-01", historyDays: intp(90)},
		{name: "Pro in 2020", from: "2020-01-01", to: "2020-01-31"},
		{name: "bad from", from: "1 Dec", to: "2026-12-01", wantField: "from", wantMsg: "must be a date (YYYY-MM-DD)"},
		{name: "bad to", from: "2026-12-01", to: "", wantField: "to", wantMsg: "must be a date (YYYY-MM-DD)"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			from, to, errs := validateTimelineExportRequest(TimelineExportRequest{From: tt.from, To: tt.to}, today, tt.historyDays)
			if tt.wantField == "" {
				require.Empty(t, errs)
				require.Equal(t, tt.from, from.Format(dayLayout))
				require.Equal(t, tt.to, to.Format(dayLayout))
				return
			}
			require.Contains(t, errs, RecipientError{Field: tt.wantField, Message: tt.wantMsg})
		})
	}
}

func TestGroupExportDay(t *testing.T) {
	loc, err := time.LoadLocation("Asia/Jakarta")
	require.NoError(t, err)
	at := func(hm string) time.Time {
		v, err := time.ParseInLocation("2006-01-02 15:04", "2026-12-01 "+hm, loc)
		require.NoError(t, err)
		return v
	}
	sari := uuid.New()
	entry := func(hm, cat, sub string) ExportEntry {
		return ExportEntry{At: at(hm), Category: cat, Subcategory: sub, ByID: sari, ByName: "Sari Wulandari"}
	}

	t.Run("periods in order", func(t *testing.T) {
		groups := groupExportDay([]ExportEntry{
			entry("20:00", "meal", "dinner"), entry("07:10", "meal", "breakfast"),
			entry("12:00", "meal", "lunch"), entry("16:00", "meal", "snack"),
		}, nil, nil, loc)
		var periods []ExportPeriod
		for _, g := range groups {
			periods = append(periods, g.Period)
		}
		require.Equal(t, []ExportPeriod{"morning", "afternoon", "evening", "night"}, periods)
	})

	t.Run("an entry at 01.00 opens the day as night", func(t *testing.T) {
		groups := groupExportDay([]ExportEntry{entry("01:00", "sleep", "night_sleep"), entry("07:00", "meal", "breakfast")}, nil, nil, loc)
		require.Len(t, groups, 2)
		require.Equal(t, ExportPeriod("night"), groups[0].Period)
	})

	t.Run("consecutive items share a group", func(t *testing.T) {
		groups := groupExportDay([]ExportEntry{entry("07:00", "meal", "breakfast"), entry("08:00", "mood", "happy")},
			[]ExportIncident{{At: at("09:00"), Type: "fall", Severity: "low", Description: "Terpeleset"}}, nil, loc)
		require.Len(t, groups, 1)
		require.Len(t, groups[0].Items, 3)
		require.Equal(t, ExportItemKind("incident"), groups[0].Items[2].Kind)
	})

	t.Run("summary ticks fold into rows", func(t *testing.T) {
		a := entry("19:30", "meal", "snack")
		a.IsSummary = true
		b := a
		c := entry("19:30", "note", "")
		c.IsSummary = true
		groups := groupExportDay([]ExportEntry{a, b, c}, nil, nil, loc)
		require.Len(t, groups, 1)
		require.Equal(t, ExportPeriod("summary"), groups[0].Period)
		rows := groups[0].Items[0].Summary
		require.Len(t, rows, 2)
		require.Equal(t, 2, rows[0].Count)
		require.Equal(t, "note", rows[1].Entry.Category)
	})

	t.Run("an old count summary carries its count", func(t *testing.T) {
		a := entry("19:30", "diaper", "wet")
		a.IsSummary = true
		n := 3.0
		a.ValueNumber = &n
		groups := groupExportDay([]ExportEntry{a}, nil, nil, loc)
		require.Equal(t, 3, groups[0].Items[0].Summary[0].Count)
	})

	t.Run("shift start and end are separate items", func(t *testing.T) {
		out := at("15:00")
		groups := groupExportDay(nil, nil, []ExportShift{{CheckedInAt: at("07:00"), CheckedOutAt: &out, ByName: "Sari"}}, loc)
		require.Len(t, groups, 2)
		require.Equal(t, ExportItemKind("shiftStart"), groups[0].Items[0].Kind)
		require.Equal(t, ExportItemKind("shiftEnd"), groups[1].Items[0].Kind)
	})
}
