package service_test

import (
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/sicecep/carelog/internal/domain"
	"github.com/sicecep/carelog/internal/service"
)

func day(s string) time.Time {
	t, err := time.Parse(time.DateOnly, s)
	if err != nil {
		panic(err)
	}
	return t
}

func TestParsePartialDate(t *testing.T) {
	tests := []struct {
		in        string
		start     string
		precision domain.DatePrecision
		end       string
	}{
		{"2026", "2026-01-01", domain.DatePrecisionYear, "2026-12-31"},
		{"2026-03", "2026-03-01", domain.DatePrecisionMonth, "2026-03-31"},
		{"2024-02", "2024-02-01", domain.DatePrecisionMonth, "2024-02-29"},
		{"2024-02-29", "2024-02-29", domain.DatePrecisionDay, "2024-02-29"},
	}
	for _, tc := range tests {
		t.Run(tc.in, func(t *testing.T) {
			d, err := service.ParsePartialDate(tc.in)
			require.NoError(t, err)
			require.Equal(t, day(tc.start), d.Start)
			require.Equal(t, tc.precision, d.Precision)
			require.Equal(t, day(tc.end), d.End())
			require.Equal(t, tc.in, d.String())
		})
	}
	for _, bad := range []string{"", "2026-13", "2025-02-29", "26", "2026-3", "2026-03-14T00:00", "0000", "2026-00", " 2026"} {
		_, err := service.ParsePartialDate(bad)
		require.Error(t, err, bad)
	}
}

func mustPartial(t *testing.T, s string) service.PartialDate {
	t.Helper()
	d, err := service.ParsePartialDate(s)
	require.NoError(t, err)
	return d
}

func TestValidateGivenOn_NotInTheFuture(t *testing.T) {
	today := day("2026-12-17")
	for _, ok := range []string{"2026-12-17", "2026-12", "2026", "2020-01-01"} {
		require.Nil(t, service.ValidateGivenOn(mustPartial(t, ok), nil, today), ok)
	}
	for _, bad := range []string{"2026-12-18", "2027-01", "2027"} {
		require.NotNil(t, service.ValidateGivenOn(mustPartial(t, bad), nil, today), bad)
	}
}

func TestValidateGivenOn_NotBeforeBirth(t *testing.T) {
	today := day("2026-12-17")
	dob := day("2020-06-15")
	for _, ok := range []string{"2020-06-15", "2020-06", "2020", "2021-01-01"} {
		require.Nil(t, service.ValidateGivenOn(mustPartial(t, ok), &dob, today), ok)
	}
	for _, bad := range []string{"2020-06-14", "2020-05", "2019"} {
		require.NotNil(t, service.ValidateGivenOn(mustPartial(t, bad), &dob, today), bad)
	}
	require.Nil(t, service.ValidateGivenOn(mustPartial(t, "1900"), nil, today), "no birth date, no lower limit")
}

// "Today" is the workspace's calendar day, not UTC's.
func TestValidateGivenOn_WorkspaceDay(t *testing.T) {
	jakarta, err := time.LoadLocation("Asia/Jakarta")
	require.NoError(t, err)
	now := time.Date(2026, 12, 16, 18, 0, 0, 0, time.UTC) // 01.00 on the 17th in Jakarta
	today := service.WorkspaceToday(now, jakarta)
	require.Equal(t, day("2026-12-17"), today)
	require.Nil(t, service.ValidateGivenOn(mustPartial(t, "2026-12-17"), nil, today))
	require.NotNil(t, service.ValidateGivenOn(mustPartial(t, "2026-12-18"), nil, today))
}
