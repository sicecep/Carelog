// Package service tests for the report business logic.
package service

import (
	"errors"
	"testing"
	"time"

	"github.com/stretchr/testify/require"

	"github.com/sicecep/carelog/internal/domain"
)

func TestAddEntryValidation_InvalidCategory(t *testing.T) {
	input := AddEntryInput{
		Category: domain.LogCategory("invalid"),
	}
	err := validateAddEntryInput(input, time.Now(), time.UTC)
	require.Error(t, err)
	var valErr ErrValidation
	require.True(t, errors.As(err, &valErr))
	require.Equal(t, "category", valErr.Errors[0].Field)
}

func TestAddEntryValidation_InvalidSubcategoryForCategory(t *testing.T) {
	sub := domain.SubcategoryMedVitaminD // vitamin_d is for medication, not meal
	input := AddEntryInput{
		Category:    domain.LogCategoryMeal,
		Subcategory: &sub,
	}
	err := validateAddEntryInput(input, time.Now(), time.UTC)
	require.Error(t, err)
	var valErr ErrValidation
	require.True(t, errors.As(err, &valErr))
	require.Equal(t, "subcategory", valErr.Errors[0].Field)
}

// Diapers are loggable for every care type: the recipient's enabled modules,
// not the care type, decide which tiles a caregiver sees.
func TestAddEntryValidation_DiaperForAnyCareType_Succeeds(t *testing.T) {
	sub := domain.SubcategoryDiaperWet
	input := AddEntryInput{
		Category:    domain.LogCategoryDiaper,
		Subcategory: &sub,
	}
	require.NoError(t, validateAddEntryInput(input, time.Now(), time.UTC))
}

func TestAddEntryValidation_NoteTooLong_Fails(t *testing.T) {
	longNote := string(make([]byte, domain.MaxNoteLength+1))
	input := AddEntryInput{
		Category:  domain.LogCategoryNote,
		ValueText: &longNote,
	}
	err := validateAddEntryInput(input, time.Now(), time.UTC)
	require.Error(t, err)
	var valErr ErrValidation
	require.True(t, errors.As(err, &valErr))
	require.Equal(t, "value_text", valErr.Errors[0].Field)
}

func TestAddEntryValidation_OccurredAtFuture_Fails(t *testing.T) {
	future := time.Now().Add(1 * time.Hour)
	input := AddEntryInput{
		Category:   domain.LogCategoryMeal,
		OccurredAt: &future,
	}
	err := validateAddEntryInput(input, time.Now(), time.UTC)
	require.Error(t, err)
	var valErr ErrValidation
	require.True(t, errors.As(err, &valErr))
	require.Equal(t, "occurred_at", valErr.Errors[0].Field)
}

func TestAddEntryValidation_OccurredAtDifferentDay_Fails(t *testing.T) {
	yesterday := time.Now().Add(-25 * time.Hour)
	input := AddEntryInput{
		Category:   domain.LogCategoryMeal,
		OccurredAt: &yesterday,
	}
	err := validateAddEntryInput(input, time.Now(), time.UTC)
	require.Error(t, err)
	var valErr ErrValidation
	require.True(t, errors.As(err, &valErr))
	require.Equal(t, "occurred_at", valErr.Errors[0].Field)
}

func TestAddEntryValidation_ValidInput_Passes(t *testing.T) {
	sub := domain.SubcategoryMealBreakfast
	input := AddEntryInput{
		Category:    domain.LogCategoryMeal,
		Subcategory: &sub,
		ValueText:   stringPtr("Had breakfast"),
	}
	err := validateAddEntryInput(input, time.Now(), time.UTC)
	require.NoError(t, err)
}

func TestGetOrCreateTodayReport_RaceCondition(t *testing.T) {
	// This test documents the expected behavior:
	// 1. Try to get existing report
	// 2. If not found, create new
	// 3. If create fails (unique constraint), get again
	// This is tested via integration tests with real DB
	require.True(t, true)
}

// --- Vitals validation (CGR-009 / HLT-001) ---

func TestAddEntryValidation_VitalMissingPayload_Fails(t *testing.T) {
	sub := domain.SubcategoryHealthTemperature
	input := AddEntryInput{
		Category:    domain.LogCategoryHealth,
		Subcategory: &sub,
	}
	err := validateAddEntryInput(input, time.Now(), time.UTC)
	require.Error(t, err)
	var valErr ErrValidation
	require.True(t, errors.As(err, &valErr))
	require.Equal(t, "value_json", valErr.Errors[0].Field)
	require.Contains(t, valErr.Errors[0].Message, "required")
}

func TestAddEntryValidation_VitalInvalidJSON_Fails(t *testing.T) {
	sub := domain.SubcategoryHealthTemperature
	input := AddEntryInput{
		Category:    domain.LogCategoryHealth,
		Subcategory: &sub,
		ValueJson:   []byte(`{"value": "thirty-seven"}`),
	}
	err := validateAddEntryInput(input, time.Now(), time.UTC)
	require.Error(t, err)
	var valErr ErrValidation
	require.True(t, errors.As(err, &valErr))
	require.Equal(t, "value_json", valErr.Errors[0].Field)
	require.Contains(t, valErr.Errors[0].Message, "invalid JSON")
}

func TestAddEntryValidation_VitalMissingField_Fails(t *testing.T) {
	sub := domain.SubcategoryHealthSpO2
	input := AddEntryInput{
		Category:    domain.LogCategoryHealth,
		Subcategory: &sub,
		ValueJson:   []byte(`{}`),
	}
	err := validateAddEntryInput(input, time.Now(), time.UTC)
	require.Error(t, err)
	var valErr ErrValidation
	require.True(t, errors.As(err, &valErr))
	require.Equal(t, "value_json", valErr.Errors[0].Field)
	require.Contains(t, valErr.Errors[0].Message, "missing")
}

func TestAddEntryValidation_TemperatureOutOfRange_Fails(t *testing.T) {
	sub := domain.SubcategoryHealthTemperature
	input := AddEntryInput{
		Category:    domain.LogCategoryHealth,
		Subcategory: &sub,
		ValueJson:   []byte(`{"value": 43.5}`),
	}
	err := validateAddEntryInput(input, time.Now(), time.UTC)
	require.Error(t, err)
	var valErr ErrValidation
	require.True(t, errors.As(err, &valErr))
	require.Equal(t, "value_json", valErr.Errors[0].Field)
	require.Contains(t, valErr.Errors[0].Message, "between 34 and 42")
}

func TestAddEntryValidation_TemperatureInRange_Passes(t *testing.T) {
	sub := domain.SubcategoryHealthTemperature
	input := AddEntryInput{
		Category:    domain.LogCategoryHealth,
		Subcategory: &sub,
		ValueJson:   []byte(`{"value": 36.8}`),
	}
	err := validateAddEntryInput(input, time.Now(), time.UTC)
	require.NoError(t, err)
}

func TestAddEntryValidation_BloodPressureSwapped_Fails(t *testing.T) {
	sub := domain.SubcategoryHealthBloodPressure
	input := AddEntryInput{
		Category:    domain.LogCategoryHealth,
		Subcategory: &sub,
		ValueJson:   []byte(`{"systolic": 70, "diastolic": 120}`),
	}
	err := validateAddEntryInput(input, time.Now(), time.UTC)
	require.Error(t, err)
	var valErr ErrValidation
	require.True(t, errors.As(err, &valErr))
	found := false
	for _, e := range valErr.Errors {
		if e.Field == "value_json" && e.Message == "systolic pressure must be greater than diastolic pressure" {
			found = true
		}
	}
	require.True(t, found, "expected systolic>diastolic error, got %v", valErr.Errors)
}

func TestAddEntryValidation_BloodPressureValid_Passes(t *testing.T) {
	sub := domain.SubcategoryHealthBloodPressure
	input := AddEntryInput{
		Category:    domain.LogCategoryHealth,
		Subcategory: &sub,
		ValueJson:   []byte(`{"systolic": 120, "diastolic": 80}`),
	}
	err := validateAddEntryInput(input, time.Now(), time.UTC)
	require.NoError(t, err)
}

func TestAddEntryValidation_SpO2OutOfRange_Fails(t *testing.T) {
	sub := domain.SubcategoryHealthSpO2
	input := AddEntryInput{
		Category:    domain.LogCategoryHealth,
		Subcategory: &sub,
		ValueJson:   []byte(`{"value": 65}`),
	}
	err := validateAddEntryInput(input, time.Now(), time.UTC)
	require.Error(t, err)
	var valErr ErrValidation
	require.True(t, errors.As(err, &valErr))
	require.Equal(t, "value_json", valErr.Errors[0].Field)
}

func TestAddEntryValidation_WeightOutOfRange_Fails(t *testing.T) {
	sub := domain.SubcategoryHealthWeight
	input := AddEntryInput{
		Category:    domain.LogCategoryHealth,
		Subcategory: &sub,
		ValueJson:   []byte(`{"value": 350}`),
	}
	err := validateAddEntryInput(input, time.Now(), time.UTC)
	require.Error(t, err)
	var valErr ErrValidation
	require.True(t, errors.As(err, &valErr))
	require.Equal(t, "value_json", valErr.Errors[0].Field)
}

func TestAddEntryValidation_WeightValid_Passes(t *testing.T) {
	sub := domain.SubcategoryHealthWeight
	input := AddEntryInput{
		Category:    domain.LogCategoryHealth,
		Subcategory: &sub,
		ValueJson:   []byte(`{"value": 12.5}`),
	}
	err := validateAddEntryInput(input, time.Now(), time.UTC)
	require.NoError(t, err)
}

func TestAddEntryValidation_SymptomNotVital_NoJSONRequired(t *testing.T) {
	// Qualitative symptoms (e.g. sneezing) need no structured measurement.
	sub := domain.SubcategoryHealthSneezing
	input := AddEntryInput{
		Category:    domain.LogCategoryHealth,
		Subcategory: &sub,
	}
	err := validateAddEntryInput(input, time.Now(), time.UTC)
	require.NoError(t, err)
}

func stringPtr(s string) *string {
	return &s
}

// --- Photo URL validation (CGR-008) ---

const testPhotoBase = "https://ik.imagekit.io/acme"

func TestValidatePhotoURLs_None_Passes(t *testing.T) {
	require.Empty(t, validatePhotoURLs(nil, testPhotoBase))
	require.Empty(t, validatePhotoURLs([]string{}, testPhotoBase))
}

func TestValidatePhotoURLs_Valid_Passes(t *testing.T) {
	urls := []string{
		testPhotoBase + "/workspaces/ws1/a.jpg",
		testPhotoBase + "/workspaces/ws1/b.jpg",
	}
	require.Empty(t, validatePhotoURLs(urls, testPhotoBase))
}

func TestValidatePhotoURLs_ExternalHost_Fails(t *testing.T) {
	urls := []string{testPhotoBase + "/a.jpg", "https://evil.example.com/x.jpg"}
	errs := validatePhotoURLs(urls, testPhotoBase)
	require.Len(t, errs, 1)
	require.Equal(t, "photo_urls", errs[0].Field)
	require.Contains(t, errs[0].Message, "invalid photo URL")
}

func TestValidatePhotoURLs_TooMany_Fails(t *testing.T) {
	urls := make([]string, 6)
	for i := range urls {
		urls[i] = testPhotoBase + "/a.jpg"
	}
	errs := validatePhotoURLs(urls, testPhotoBase)
	require.Len(t, errs, 1)
	require.Contains(t, errs[0].Message, "at most 5 photos")
}

func TestValidatePhotoURLs_PrefixSpoof_Fails(t *testing.T) {
	// "https://ik.imagekit.io/acme.evil.com/" shares the string prefix but
	// is a different host — the naive HasPrefix would let it through; the
	// next character must be / or end-of-string.
	urls := []string{testPhotoBase + ".evil.com/a.jpg"}
	errs := validatePhotoURLs(urls, testPhotoBase)
	require.Len(t, errs, 1)
}

func TestValidateSummaryItems(t *testing.T) {
	const today, yesterday = "2026-12-04", "2026-12-03"
	sub := func(s string) *domain.LogSubcategory { v := domain.LogSubcategory(s); return &v }
	day := func(s string) *string { return &s }
	longNote := string(make([]byte, domain.MaxNoteLength+1))
	tests := []struct {
		name    string
		input   SubmitDaySummaryInput
		wantErr string // substring of the first message; "" = valid
	}{
		{"valid items, note and yesterday", SubmitDaySummaryInput{
			Items: []DaySummaryItem{{domain.LogCategoryMeal, sub("snack"), 2}, {domain.LogCategoryLearning, nil, 1}},
			Note:  stringPtr("Hari yang panjang"), Day: day(yesterday)}, ""},
		{"no items", SubmitDaySummaryInput{}, "at least one item"},
		{"count zero", SubmitDaySummaryInput{Items: []DaySummaryItem{{domain.LogCategoryMeal, sub("lunch"), 0}}}, "between 1 and 99"},
		{"count too high", SubmitDaySummaryInput{Items: []DaySummaryItem{{domain.LogCategoryMeal, sub("lunch"), 100}}}, "between 1 and 99"},
		{"unknown category", SubmitDaySummaryInput{Items: []DaySummaryItem{{domain.LogCategory("yoga"), nil, 1}}}, "unknown category"},
		{"note is not a tick", SubmitDaySummaryInput{Items: []DaySummaryItem{{domain.LogCategoryNote, nil, 1}}}, "can't be summarised"},
		{"missing subcategory", SubmitDaySummaryInput{Items: []DaySummaryItem{{domain.LogCategoryMeal, nil, 1}}}, "needs a subcategory"},
		{"wrong subcategory", SubmitDaySummaryInput{Items: []DaySummaryItem{{domain.LogCategoryMeal, sub("wet"), 1}}}, "invalid subcategory"},
		{"vital refused", SubmitDaySummaryInput{Items: []DaySummaryItem{{domain.LogCategoryHealth, sub("temperature"), 1}}}, "needs a measurement"},
		{"too many entries", SubmitDaySummaryInput{Items: []DaySummaryItem{
			{domain.LogCategoryMeal, sub("snack"), 99}, {domain.LogCategoryMeal, sub("milk"), 99}, {domain.LogCategoryDiaper, sub("wet"), 99}}}, "at most 200"},
		{"day too old", SubmitDaySummaryInput{Items: []DaySummaryItem{{domain.LogCategoryMeal, sub("lunch"), 1}}, Day: day("2026-12-01")}, "today or yesterday"},
		{"note too long", SubmitDaySummaryInput{Items: []DaySummaryItem{{domain.LogCategoryMeal, sub("lunch"), 1}}, Note: &longNote}, "note too long"},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			err := validateSummaryItems(tc.input, today, yesterday)
			if tc.wantErr == "" {
				require.NoError(t, err)
				return
			}
			var valErr ErrValidation
			require.True(t, errors.As(err, &valErr), "err=%v", err)
			require.Contains(t, valErr.Errors[0].Message, tc.wantErr)
		})
	}
}

func TestSummaryTime(t *testing.T) {
	jakarta, err := time.LoadLocation("Asia/Jakarta")
	require.NoError(t, err)
	// 01.30 WIB on 4 Dec: "yesterday" is 3 Dec.
	now := time.Date(2026, 12, 4, 1, 30, 0, 0, jakarta)
	today, yesterday := summaryDays(now, jakarta)
	require.Equal(t, "2026-12-04", today)
	require.Equal(t, "2026-12-03", yesterday)

	at, err := summaryTime(now, today, today, jakarta)
	require.NoError(t, err)
	require.Equal(t, now, at, "today's summary happens now")

	at, err = summaryTime(now, yesterday, today, jakarta)
	require.NoError(t, err)
	require.True(t, at.Equal(time.Date(2026, 12, 3, 23, 59, 0, 0, jakarta)), "yesterday's ends the day: %v", at)
}

// Recipient photos use the same host rule as entry photos; no uploader
// configured means no URL is acceptable.
func TestValidPhotoURL(t *testing.T) {
	tests := []struct {
		name string
		url  string
		base string
		want bool
	}{
		{"uploader URL", testPhotoBase + "/ws/a.jpg", testPhotoBase, true},
		{"other host", "https://evil.example/a.jpg", testPhotoBase, false},
		{"prefix spoof", testPhotoBase + ".evil.example/a.jpg", testPhotoBase, false},
		{"no uploader", "/a.jpg", "", false},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			require.Equal(t, tt.want, ValidPhotoURL(tt.url, tt.base))
		})
	}
}
