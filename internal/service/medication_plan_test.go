package service

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func validPlan() MedicationPlanInput {
	return MedicationPlanInput{
		Name: "  Obat tensi ", DoseText: "1 tablet", MealInstruction: "after_meal",
		Times: []string{"19:00", "07:00"}, StartOn: "2027-01-04",
	}
}

func TestValidateMedicationPlan(t *testing.T) {
	const today = "2027-01-04"

	t.Run("trims, sorts times and fills every day", func(t *testing.T) {
		in := validPlan()
		require.Empty(t, validateMedicationPlan(&in, today, false))
		require.Equal(t, "Obat tensi", in.Name)
		require.Equal(t, []string{"07:00", "19:00"}, in.Times)
		require.Equal(t, []int{1, 2, 3, 4, 5, 6, 7}, in.Weekdays)
	})
	t.Run("duplicate times and weekdays are merged", func(t *testing.T) {
		in := validPlan()
		in.Times = []string{"07:00", "07:00"}
		in.Weekdays = []int{5, 1, 3, 1}
		require.Empty(t, validateMedicationPlan(&in, today, false))
		require.Equal(t, []string{"07:00"}, in.Times)
		require.Equal(t, []int{1, 3, 5}, in.Weekdays)
	})
	t.Run("start_on defaults to today", func(t *testing.T) {
		in := validPlan()
		in.StartOn = ""
		require.Empty(t, validateMedicationPlan(&in, today, false))
		require.Equal(t, today, in.StartOn)
	})

	tests := []struct {
		name  string
		edit  func(*MedicationPlanInput)
		field string
	}{
		{"name required", func(in *MedicationPlanInput) { in.Name = "  " }, "name"},
		{"name too long", func(in *MedicationPlanInput) { in.Name = strings.Repeat("a", 101) }, "name"},
		{"dose required", func(in *MedicationPlanInput) { in.DoseText = "" }, "dose_text"},
		{"dose too long", func(in *MedicationPlanInput) { in.DoseText = strings.Repeat("a", 61) }, "dose_text"},
		{"note too long", func(in *MedicationPlanInput) { in.Note = strings.Repeat("a", 301) }, "note"},
		{"NUL refused", func(in *MedicationPlanInput) { in.Note = "a\x00b" }, "note"},
		{"unknown meal instruction", func(in *MedicationPlanInput) { in.MealInstruction = "lunch" }, "meal_instruction"},
		{"no times", func(in *MedicationPlanInput) { in.Times = nil }, "times"},
		{"24:00 is not a time", func(in *MedicationPlanInput) { in.Times = []string{"24:00"} }, "times"},
		{"7:00 needs two digits", func(in *MedicationPlanInput) { in.Times = []string{"7:00"} }, "times"},
		{"seven times", func(in *MedicationPlanInput) {
			in.Times = []string{"01:00", "02:00", "03:00", "04:00", "05:00", "06:00", "07:00"}
		}, "times"},
		{"weekday 0", func(in *MedicationPlanInput) { in.Weekdays = []int{0} }, "weekdays"},
		{"weekday 8", func(in *MedicationPlanInput) { in.Weekdays = []int{8} }, "weekdays"},
		{"start in the past", func(in *MedicationPlanInput) { in.StartOn = "2027-01-03" }, "start_on"},
		{"start not a date", func(in *MedicationPlanInput) { in.StartOn = "4 Jan" }, "start_on"},
		{"end before start", func(in *MedicationPlanInput) { in.EndsOn = "2027-01-03" }, "ends_on"},
		{"end not a date", func(in *MedicationPlanInput) { in.EndsOn = "2027-02-30" }, "ends_on"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			in := validPlan()
			tc.edit(&in)
			require.Contains(t, errFields(validateMedicationPlan(&in, today, false)), tc.field)
		})
	}

	t.Run("an edit keeps a start date in the past", func(t *testing.T) {
		in := validPlan()
		in.StartOn = "2026-12-02"
		require.Empty(t, validateMedicationPlan(&in, today, true))
	})
}
