package domain_test

import (
	"testing"

	"github.com/stretchr/testify/require"

	"github.com/sicecep/carelog/internal/domain"
)

// TestValidators drives each enum's validator through a shared table so a new
// enum can't slip in without a matching test.
func TestValidators(t *testing.T) {
	cases := []struct {
		name    string
		check   func(string) bool
		valid   []string
		invalid []string
	}{
		{"Role", domain.IsValidRole,
			[]string{"owner", "caregiver", "viewer"},
			[]string{"", "OWNER", "admin", " owner"}},
		{"CareType", domain.IsValidCareType,
			[]string{"child", "infant", "elderly", "patient"},
			[]string{"", "adult", "Child"}},
		{"Module", domain.IsValidModule,
			[]string{"meal", "sleep", "diaper", "medication", "activity", "mood", "health", "learning", "therapy", "note"},
			[]string{"", "other", "Meal", "vitamins"}}, // "other" is a LogCategory but never a Module
		{"LogCategory", domain.IsValidLogCategory,
			[]string{"meal", "sleep", "diaper", "medication", "activity", "mood", "health", "learning", "therapy", "note", "other"},
			[]string{"", "snack", "Meal"}},
		{"IncidentType", domain.IsValidIncidentType,
			[]string{"fall", "injury", "medical", "behavioral", "environmental", "other"},
			[]string{"", "fire"}},
		{"Severity", domain.IsValidSeverity,
			[]string{"low", "medium", "high", "emergency"},
			[]string{"", "critical", "LOW"}},
		{"ReportStatus", domain.IsValidReportStatus,
			[]string{"draft", "submitted", "acknowledged"},
			[]string{"", "closed", "Draft"}},
		{"ContributorRole", domain.IsValidContributorRole,
			[]string{"caregiver", "owner"},
			[]string{"viewer", ""}}, // viewer is a Role but not a ContributorRole
		{"ReportType", domain.IsValidReportType,
			[]string{"detailed", "summary"},
			[]string{"", "brief"}},
		{"Plan", domain.IsValidPlan,
			[]string{"free", "starter", "pro"},
			[]string{"", "enterprise"}},
		{"Locale", domain.IsValidLocale,
			[]string{"id", "en"},
			[]string{"", "jv", "ID"}},
		{"AllergyStatus", domain.IsValidAllergyStatus,
			[]string{"unknown", "none", "listed"},
			[]string{"", "x", "None"}},
		{"BloodType", domain.IsValidBloodType,
			[]string{"A", "B", "AB", "O"},
			[]string{"", "x", "a", "O+"}},
		{"Rhesus", domain.IsValidRhesus,
			[]string{"positive", "negative"},
			[]string{"", "x", "+"}},
		{"DatePrecision", domain.IsValidDatePrecision,
			[]string{"day", "month", "year"},
			[]string{"", "x", "week"}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			for _, v := range tc.valid {
				require.Truef(t, tc.check(v), "%q should be a valid %s", v, tc.name)
			}
			for _, v := range tc.invalid {
				require.Falsef(t, tc.check(v), "%q should not be a valid %s", v, tc.name)
			}
		})
	}
}

// TestSeverityRank pins the ordering used by callers that compare urgency.
func TestSeverityRank(t *testing.T) {
	require.Less(t, domain.SeverityLow.Rank(), domain.SeverityEmergency.Rank())
	require.Equal(t, 0, domain.SeverityLow.Rank())
	require.Equal(t, 3, domain.SeverityEmergency.Rank())
	require.Equal(t, -1, domain.Severity("nope").Rank())
}

// TestPlanLimits mirrors the seeded plan_configs rows. If a limit changes in the
// migration, this test forces the developer to change the domain constants too.
func TestPlanLimits(t *testing.T) {
	free, ok := domain.LimitsFor(domain.PlanFree)
	require.True(t, ok)
	require.Equal(t, 2, *free.MaxRecipients)
	require.Equal(t, 3, *free.MaxCaregivers)
	require.Equal(t, 7, *free.HistoryDays)
	require.Equal(t, 500, *free.StorageMB)
	require.Equal(t, 1, free.MaxBackfillDay)
	require.False(t, free.HealthSummary, "the summary is Starter and Pro (PRD §6.12)")
	require.False(t, free.HealthRecords, "Free keeps only allergies and emergency contacts")
	require.False(t, free.Shifts, "shifts are Pro only")
	require.False(t, free.TimelineExport, "the Linimasa PDF is Starter and Pro")

	starter, ok := domain.LimitsFor(domain.PlanStarter)
	require.True(t, ok)
	require.True(t, starter.HealthSummary)
	require.True(t, starter.HealthRecords)
	require.False(t, starter.Shifts, "shifts are Pro only")
	require.True(t, starter.TimelineExport)

	pro, ok := domain.LimitsFor(domain.PlanPro)
	require.True(t, ok)
	require.Equal(t, 10, *pro.MaxRecipients, "pro is capped at 10 profiles")
	require.Nil(t, pro.MaxCaregivers, "pro plan should be unlimited")
	require.Nil(t, pro.HistoryDays, "pro plan should be unlimited")
	require.Equal(t, 20480, *pro.StorageMB)
	require.True(t, pro.HealthSummary)
	require.True(t, pro.HealthRecords)
	require.True(t, pro.Shifts)
	require.True(t, pro.TimelineExport)

	_, ok = domain.LimitsFor(domain.Plan("mystery"))
	require.False(t, ok)
}

// TestDefaultModulesForCareType pins the per-care-type defaults. These drive
// both the wizard's pre-checked toggles and the server's subset validation, so a
// change here is a change to what a profile is allowed to enable.
func TestDefaultModulesForCareType(t *testing.T) {
	cases := []struct {
		careType domain.CareType
		want     []domain.Module
	}{
		{domain.CareTypeInfant, []domain.Module{
			domain.ModuleMeal, domain.ModuleSleep, domain.ModuleDiaper,
			domain.ModuleHealth, domain.ModuleMood, domain.ModuleNote,
		}},
		{domain.CareTypeChild, []domain.Module{
			domain.ModuleMeal, domain.ModuleSleep, domain.ModuleActivity,
			domain.ModuleLearning, domain.ModuleMood, domain.ModuleHealth,
			domain.ModuleNote,
		}},
		{domain.CareTypeElderly, []domain.Module{
			domain.ModuleMeal, domain.ModuleMedication, domain.ModuleHealth,
			domain.ModuleMood, domain.ModuleActivity, domain.ModuleNote,
		}},
		{domain.CareTypePatient, []domain.Module{
			domain.ModuleMedication, domain.ModuleHealth, domain.ModuleTherapy,
			domain.ModuleNote, domain.ModuleMeal, domain.ModuleMood,
		}},
	}

	for _, tc := range cases {
		t.Run(tc.careType.String(), func(t *testing.T) {
			got, ok := domain.DefaultModulesForCareType(tc.careType)
			require.True(t, ok)
			require.Equal(t, tc.want, got)

			for _, m := range got {
				require.Truef(t, domain.IsValidModule(m.String()),
					"%q is a default but not a valid Module", m)
			}
		})
	}
}

// TestEveryCareTypeHasDefaultModules stops a new care type from shipping without
// defaults, which would leave the wizard's step 3 empty.
func TestEveryCareTypeHasDefaultModules(t *testing.T) {
	for _, c := range domain.CareTypes {
		mods, ok := domain.DefaultModulesForCareType(c)
		require.Truef(t, ok, "care type %q has no default modules", c)
		require.NotEmptyf(t, mods, "care type %q has an empty default module set", c)
	}

	_, ok := domain.DefaultModulesForCareType(domain.CareType("alien"))
	require.False(t, ok)
}

// TestDefaultModulesAreACopy guards the accessor's defensive copy: a caller that
// mutates the returned slice must not corrupt the shared defaults.
func TestDefaultModulesAreACopy(t *testing.T) {
	first, ok := domain.DefaultModulesForCareType(domain.CareTypeInfant)
	require.True(t, ok)
	first[0] = domain.ModuleTherapy

	second, ok := domain.DefaultModulesForCareType(domain.CareTypeInfant)
	require.True(t, ok)
	require.Equal(t, domain.ModuleMeal, second[0], "defaults were mutated by a caller")
}

func TestDefaultLocaleIsIndonesian(t *testing.T) {
	require.Equal(t, domain.LocaleID, domain.DefaultLocale)
}

// TestLogSubcategories validates subcategory constants and validators per LOG-005.
func TestLogSubcategories(t *testing.T) {
	t.Run("Meal subcategories", func(t *testing.T) {
		subs := domain.LogSubcategoriesFor(domain.LogCategoryMeal)
		require.Equal(t, 6, len(subs))
		require.Contains(t, subs, domain.SubcategoryMealBreakfast)
		require.Contains(t, subs, domain.SubcategoryMealLunch)
		require.Contains(t, subs, domain.SubcategoryMealDinner)
		require.Contains(t, subs, domain.SubcategoryMealSnack)
		require.Contains(t, subs, domain.SubcategoryMealMilk)
		require.Contains(t, subs, domain.SubcategoryMealFormula)
	})

	t.Run("Medication subcategories", func(t *testing.T) {
		subs := domain.LogSubcategoriesFor(domain.LogCategoryMedication)
		require.Equal(t, 4, len(subs))
		require.Contains(t, subs, domain.SubcategoryMedVitaminD)
		require.Contains(t, subs, domain.SubcategoryMedIron)
		require.Contains(t, subs, domain.SubcategoryMedMultivitamin)
		require.Contains(t, subs, domain.SubcategoryMedCustom)
	})

	t.Run("Activity subcategories", func(t *testing.T) {
		subs := domain.LogSubcategoriesFor(domain.LogCategoryActivity)
		require.Equal(t, 9, len(subs))
		require.Contains(t, subs, domain.SubcategoryActivityOutdoor)
		require.Contains(t, subs, domain.SubcategoryActivityIndoor)
		require.Contains(t, subs, domain.SubcategoryActivityReading)
		require.Contains(t, subs, domain.SubcategoryActivityTV)
		require.Contains(t, subs, domain.SubcategoryActivityBath)
		require.Contains(t, subs, domain.SubcategoryActivityWalk)
		require.Contains(t, subs, domain.SubcategoryActivityEducational)
		require.Contains(t, subs, domain.SubcategoryActivityDrawing)
		require.Contains(t, subs, domain.SubcategoryActivitySinging)
	})

	t.Run("Sleep subcategories", func(t *testing.T) {
		subs := domain.LogSubcategoriesFor(domain.LogCategorySleep)
		require.Equal(t, 3, len(subs))
		require.Contains(t, subs, domain.SubcategorySleepMorning)
		require.Contains(t, subs, domain.SubcategorySleepAfternoon)
		require.Contains(t, subs, domain.SubcategorySleepNight)
	})

	t.Run("Diaper subcategories", func(t *testing.T) {
		subs := domain.LogSubcategoriesFor(domain.LogCategoryDiaper)
		require.Equal(t, 4, len(subs))
		require.Contains(t, subs, domain.SubcategoryDiaperWet)
		require.Contains(t, subs, domain.SubcategoryDiaperDirty)
		require.Contains(t, subs, domain.SubcategoryDiaperBoth)
		require.Contains(t, subs, domain.SubcategoryDiaperDry)
	})

	t.Run("Mood subcategories", func(t *testing.T) {
		subs := domain.LogSubcategoriesFor(domain.LogCategoryMood)
		require.Equal(t, 6, len(subs))
		require.Contains(t, subs, domain.SubcategoryMoodHappy)
		require.Contains(t, subs, domain.SubcategoryMoodCalm)
		require.Contains(t, subs, domain.SubcategoryMoodFussy)
		require.Contains(t, subs, domain.SubcategoryMoodCrying)
		require.Contains(t, subs, domain.SubcategoryMoodSleepy)
		require.Contains(t, subs, domain.SubcategoryMoodIrritable)
	})

	t.Run("Health subcategories", func(t *testing.T) {
		subs := domain.LogSubcategoriesFor(domain.LogCategoryHealth)
		require.Equal(t, 9, len(subs))
		require.Contains(t, subs, domain.SubcategoryHealthSneezing)
		require.Contains(t, subs, domain.SubcategoryHealthCoughing)
		require.Contains(t, subs, domain.SubcategoryHealthVomiting)
		require.Contains(t, subs, domain.SubcategoryHealthRash)
		require.Contains(t, subs, domain.SubcategoryHealthNormal)
		// Vitals (CGR-009 / HLT-001)
		require.Contains(t, subs, domain.SubcategoryHealthTemperature)
		require.Contains(t, subs, domain.SubcategoryHealthBloodPressure)
		require.Contains(t, subs, domain.SubcategoryHealthSpO2)
		require.Contains(t, subs, domain.SubcategoryHealthWeight)
	})

	t.Run("Categories without subcategories return nil", func(t *testing.T) {
		require.Nil(t, domain.LogSubcategoriesFor(domain.LogCategoryLearning))
		require.Nil(t, domain.LogSubcategoriesFor(domain.LogCategoryTherapy))
		require.Nil(t, domain.LogSubcategoriesFor(domain.LogCategoryNote))
		require.Nil(t, domain.LogSubcategoriesFor(domain.LogCategoryOther))
	})
}

// TestIsValidLogSubcategoryFor validates the subcategory validator.
func TestIsValidLogSubcategoryFor(t *testing.T) {
	require.True(t, domain.IsValidLogSubcategoryFor(domain.LogCategoryMeal, "breakfast"))
	require.True(t, domain.IsValidLogSubcategoryFor(domain.LogCategoryMeal, "lunch"))
	require.False(t, domain.IsValidLogSubcategoryFor(domain.LogCategoryMeal, "dinner_time")) // invalid
	require.False(t, domain.IsValidLogSubcategoryFor(domain.LogCategoryMeal, "wet"))         // wrong category
	require.True(t, domain.IsValidLogSubcategoryFor(domain.LogCategoryDiaper, "wet"))
	require.False(t, domain.IsValidLogSubcategoryFor(domain.LogCategoryDiaper, "breakfast"))

	// Categories without subcategories only allow empty string
	require.True(t, domain.IsValidLogSubcategoryFor(domain.LogCategoryNote, ""))
	require.False(t, domain.IsValidLogSubcategoryFor(domain.LogCategoryNote, "something"))
}

// TestRecipientMeasurementRanges pins the profile bounds to the CHECK
// constraints in migration 20261123100000_recipient_weight_height.
func TestRecipientMeasurementRanges(t *testing.T) {
	tests := []struct {
		name  string
		r     domain.MeasurementRange
		value float64
		want  bool
	}{
		{"weight at min", domain.RecipientWeight, 0.5, true},
		{"weight at max", domain.RecipientWeight, 300, true},
		{"weight below min", domain.RecipientWeight, 0.49, false},
		{"weight above max", domain.RecipientWeight, 300.01, false},
		{"height at min", domain.RecipientHeight, 20, true},
		{"height at max", domain.RecipientHeight, 250, true},
		{"height below min", domain.RecipientHeight, 19.9, false},
		{"height above max", domain.RecipientHeight, 250.1, false},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			require.Equal(t, tc.want, tc.r.Contains(tc.value))
		})
	}
}

func TestGenders(t *testing.T) {
	for _, g := range domain.Genders {
		require.True(t, domain.IsValidGender(g.String()))
	}
	require.False(t, domain.IsValidGender(""))
	require.False(t, domain.IsValidGender("Male"))
}

// TestMaxNoteLength ensures the constant is correct per LOG-005.
func TestMaxNoteLength(t *testing.T) {
	require.Equal(t, 500, domain.MaxNoteLength)
}

// TestChartMetrics pins the chart order (PRD §6.12 HRC-005 (1)).
func TestChartMetrics(t *testing.T) {
	require.Equal(t, []domain.ChartMetric{
		domain.ChartMetricWeight, domain.ChartMetricHeight, domain.ChartMetricBloodPressure,
		domain.ChartMetricTemperature, domain.ChartMetricSpO2,
	}, domain.ChartMetrics)
	require.True(t, domain.ChartMetricWeight.Valid())
	require.False(t, domain.ChartMetric("pulse").Valid())
	require.Equal(t, 1000, domain.MaxMeasurements)
}
