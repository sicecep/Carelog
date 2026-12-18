package service

import (
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

// RFC §21.7: a dose can be recorded from 2 h before to 12 h after it is due,
// and counts as overdue 60 min after.
func TestDoseState(t *testing.T) {
	due := time.Date(2027, 1, 4, 13, 0, 0, 0, time.UTC)
	at := func(hhmm string, nextDay bool) time.Time {
		h, m, err := parseHHMM(hhmm)
		require.NoError(t, err)
		d := 4
		if nextDay {
			d = 5
		}
		return time.Date(2027, 1, d, h, m, 0, 0, time.UTC)
	}
	tests := []struct {
		name                string
		now                 time.Time
		recorded            string
		status              string
		overdue, recordable bool
	}{
		{"too early", at("10:59", false), "", "open", false, false},
		{"two hours before", at("11:00", false), "", "open", false, true},
		{"overdue after an hour", at("14:01", false), "", "open", true, true},
		{"twelve hours late", at("01:00", true), "", "open", true, true},
		{"too late", at("01:01", true), "", "open", true, false},
		{"refused", at("13:30", false), "refused", "refused", false, false},
		{"unrecorded can still be recorded", at("15:00", false), "unrecorded", "unrecorded", false, true},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			status, overdue, recordable := doseState(due, tc.now, tc.recorded)
			require.Equal(t, tc.status, status)
			require.Equal(t, tc.overdue, overdue, "overdue")
			require.Equal(t, tc.recordable, recordable, "recordable")
		})
	}
}
