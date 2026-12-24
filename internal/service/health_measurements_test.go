package service

import (
	"testing"
	"time"

	"github.com/stretchr/testify/require"
)

func TestValidateMeasurementInput(t *testing.T) {
	today := time.Date(2026, 12, 24, 0, 0, 0, 0, time.UTC)
	dob := time.Date(1948, 5, 20, 0, 0, 0, 0, time.UTC)
	f := func(v float64) *float64 { return &v }
	for _, tc := range []struct {
		name  string
		in    MeasurementInput
		field string // "" = valid
	}{
		{"neither value", MeasurementInput{MeasuredOn: "2026-12-01"}, "weight_kg"},
		{"no date", MeasurementInput{WeightKg: f(60)}, "measured_on"},
		{"bad date", MeasurementInput{MeasuredOn: "1 Des", WeightKg: f(60)}, "measured_on"},
		{"tomorrow", MeasurementInput{MeasuredOn: "2026-12-25", WeightKg: f(60)}, "measured_on"},
		{"before birth", MeasurementInput{MeasuredOn: "1948-05-19", WeightKg: f(60)}, "measured_on"},
		{"weight too low", MeasurementInput{MeasuredOn: "2026-12-01", WeightKg: f(0.4)}, "weight_kg"},
		{"weight too high", MeasurementInput{MeasuredOn: "2026-12-01", WeightKg: f(301)}, "weight_kg"},
		{"height too low", MeasurementInput{MeasuredOn: "2026-12-01", HeightCm: f(19.9)}, "height_cm"},
		{"height too high", MeasurementInput{MeasuredOn: "2026-12-01", HeightCm: f(251)}, "height_cm"},
		{"weight only", MeasurementInput{MeasuredOn: "2026-12-01", WeightKg: f(60)}, ""},
		{"height only", MeasurementInput{MeasuredOn: "2026-12-01", HeightCm: f(150)}, ""},
		{"both, today", MeasurementInput{MeasuredOn: "2026-12-24", WeightKg: f(60), HeightCm: f(150)}, ""},
		{"birth day", MeasurementInput{MeasuredOn: "1948-05-20", WeightKg: f(3.1)}, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			day, errs := validateMeasurementInput(tc.in, &dob, today)
			if tc.field == "" {
				require.Empty(t, errs)
				require.Equal(t, tc.in.MeasuredOn, day.Format(time.DateOnly))
				return
			}
			require.NotEmpty(t, errs)
			require.Equal(t, tc.field, errs[0].Field)
		})
	}
	t.Run("no birth date", func(t *testing.T) {
		_, errs := validateMeasurementInput(MeasurementInput{MeasuredOn: "1900-01-01", WeightKg: f(60)}, nil, today)
		require.Empty(t, errs)
	})
}
