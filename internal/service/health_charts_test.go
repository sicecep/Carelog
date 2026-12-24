package service

import (
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestChartWindow(t *testing.T) {
	jakarta, _ := time.LoadLocation("Asia/Jakarta")
	jayapura, _ := time.LoadLocation("Asia/Jayapura")
	free, starter := 7, 90
	now := time.Date(2026, 12, 24, 10, 0, 0, 0, jakarta)
	for _, tc := range []struct {
		name    string
		r       ChartRange
		history *int
		now     time.Time
		loc     *time.Location
		since   time.Time
		ok      bool
	}{
		{"7 days on Free", ChartRange7, &free, now, jakarta, time.Date(2026, 12, 18, 0, 0, 0, 0, jakarta), true},
		{"30 days on Free is locked", ChartRange30, &free, now, jakarta, time.Time{}, false},
		{"90 days on Starter", ChartRange90, &starter, now, jakarta, time.Date(2026, 9, 26, 0, 0, 0, 0, jakarta), true},
		{"90 days on Pro", ChartRange90, nil, now, jakarta, time.Date(2026, 9, 26, 0, 0, 0, 0, jakarta), true},
		{"all on Free is the Free window", ChartRangeAll, &free, now, jakarta, time.Date(2026, 12, 18, 0, 0, 0, 0, jakarta), true},
		{"all on Pro is everything", ChartRangeAll, nil, now, jakarta, time.Time{}, true},
		{"Jayapura just after midnight", ChartRange7, &free, time.Date(2026, 12, 24, 0, 30, 0, 0, jayapura), jayapura,
			time.Date(2026, 12, 18, 0, 0, 0, 0, jayapura), true},
		{"the instant is read in the workspace zone", ChartRange7, &free, time.Date(2026, 12, 23, 17, 30, 0, 0, time.UTC), jakarta,
			time.Date(2026, 12, 18, 0, 0, 0, 0, jakarta), true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			since, ok := chartWindow(tc.r, tc.history, tc.now, tc.loc)
			require.Equal(t, tc.ok, ok)
			if ok {
				require.True(t, tc.since.Equal(since), "since %s, want %s", since, tc.since)
			}
		})
	}
}
