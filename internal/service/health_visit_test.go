package service

import (
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestValidateVisitInput(t *testing.T) {
	dob := time.Date(1950, 5, 20, 0, 0, 0, 0, time.UTC)
	valid := func() VisitInput {
		return VisitInput{VisitedOn: "2026-11-22", NextVisitOn: "2026-12-22", Reason: " Kontrol pascastroke ", Doctor: "dr. Ratna"}
	}
	tests := []struct {
		name  string
		edit  func(*VisitInput)
		dob   *time.Time
		field string
	}{
		{"empty reason", func(v *VisitInput) { v.Reason = "  " }, nil, "reason"},
		{"long reason", func(v *VisitInput) { v.Reason = strings.Repeat("a", 201) }, nil, "reason"},
		{"long doctor", func(v *VisitInput) { v.Doctor = strings.Repeat("a", 101) }, nil, "doctor"},
		{"long result", func(v *VisitInput) { v.Result = strings.Repeat("a", 1001) }, nil, "result"},
		{"long advice", func(v *VisitInput) { v.Advice = strings.Repeat("a", 1001) }, nil, "advice"},
		{"NUL in advice", func(v *VisitInput) { v.Advice = "a\x00b" }, nil, "advice"},
		{"visit tomorrow", func(v *VisitInput) { v.VisitedOn = "2026-12-19"; v.NextVisitOn = "" }, nil, "visited_on"},
		{"before birth", func(v *VisitInput) { v.VisitedOn = "1950-05-19" }, &dob, "visited_on"},
		{"next equals visit", func(v *VisitInput) { v.NextVisitOn = v.VisitedOn }, nil, "next_visit_on"},
		{"malformed visit date", func(v *VisitInput) { v.VisitedOn = "22-11-2026" }, nil, "visited_on"},
		{"malformed next date", func(v *VisitInput) { v.NextVisitOn = "2026-13-01" }, nil, "next_visit_on"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			in := valid()
			tt.edit(&in)
			errs := validateVisitInput(&in, tt.dob, "2026-12-18")
			require.Len(t, errs, 1, "%v", errs)
			require.Equal(t, tt.field, errs[0].Field)
		})
	}

	t.Run("valid input is trimmed", func(t *testing.T) {
		in := valid()
		require.Empty(t, validateVisitInput(&in, &dob, "2026-12-18"))
		require.Equal(t, "Kontrol pascastroke", in.Reason)
	})
	t.Run("forty years ago without a birth date", func(t *testing.T) {
		in := VisitInput{VisitedOn: "1986-01-01", Reason: "Cacar"}
		require.Empty(t, validateVisitInput(&in, nil, "2026-12-18"))
	})
	t.Run("visit today", func(t *testing.T) {
		in := VisitInput{VisitedOn: "2026-12-18", Reason: "Batuk"}
		require.Empty(t, validateVisitInput(&in, nil, "2026-12-18"))
	})
}
