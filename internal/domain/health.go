package domain

import "time"

// Health records (PRD §6.12, RFC §21).

// AllergyStatus records whether allergies were answered. An empty list alone
// cannot tell "none known" from "nobody filled this in", and mistaking the
// second for the first is dangerous.
type AllergyStatus string

const (
	AllergyStatusUnknown AllergyStatus = "unknown"
	AllergyStatusNone    AllergyStatus = "none"
	AllergyStatusListed  AllergyStatus = "listed"
)

// AllergyStatuses lists every valid AllergyStatus in display order.
var AllergyStatuses = []AllergyStatus{AllergyStatusUnknown, AllergyStatusNone, AllergyStatusListed}

func (a AllergyStatus) String() string { return string(a) }

// IsValidAllergyStatus reports whether s names a known allergy status.
func IsValidAllergyStatus(s string) bool { return isValid(AllergyStatuses, s) }

// BloodType is an ABO blood group.
type BloodType string

const (
	BloodTypeA  BloodType = "A"
	BloodTypeB  BloodType = "B"
	BloodTypeAB BloodType = "AB"
	BloodTypeO  BloodType = "O"
)

// BloodTypes lists every valid BloodType in display order.
var BloodTypes = []BloodType{BloodTypeA, BloodTypeB, BloodTypeAB, BloodTypeO}

func (b BloodType) String() string { return string(b) }

// IsValidBloodType reports whether s names a known blood group.
func IsValidBloodType(s string) bool { return isValid(BloodTypes, s) }

// Rhesus is the Rh factor of a blood group.
type Rhesus string

const (
	RhesusPositive Rhesus = "positive"
	RhesusNegative Rhesus = "negative"
)

// Rhesuses lists every valid Rhesus value.
var Rhesuses = []Rhesus{RhesusPositive, RhesusNegative}

func (r Rhesus) String() string { return string(r) }

// IsValidRhesus reports whether s names a known Rh factor.
func IsValidRhesus(s string) bool { return isValid(Rhesuses, s) }

// DatePrecision says how much of a date is known: families often remember
// only the month or the year of an old vaccine.
type DatePrecision string

const (
	DatePrecisionDay   DatePrecision = "day"
	DatePrecisionMonth DatePrecision = "month"
	DatePrecisionYear  DatePrecision = "year"
)

// DatePrecisions lists every valid DatePrecision, most precise first.
var DatePrecisions = []DatePrecision{DatePrecisionDay, DatePrecisionMonth, DatePrecisionYear}

func (d DatePrecision) String() string { return string(d) }

// IsValidDatePrecision reports whether s names a known precision.
func IsValidDatePrecision(s string) bool { return isValid(DatePrecisions, s) }

// HealthConsentVersion identifies the consent text owners accept before the
// first health data is saved for a recipient (HRC-000). Changing the text
// means a new version, and owners are asked again.
const HealthConsentVersion = "2026-12"

// Limits on health records. Lengths count characters, not bytes.
const (
	MaxAllergies         = 20
	MaxConditions        = 20
	MaxEmergencyContacts = 3
	MaxVaccinations      = 200
	HealthNameMax        = 100
	HealthReactionMax    = 200
	HealthOtherNotesMax  = 1000
	VaccineDoseLabelMax  = 50
	VaccineNoteMax       = 500
	// Doctor visits (HRC-004). MaxVisits is a default chosen in step 3; the
	// spec sets none.
	MaxVisits      = 300
	VisitReasonMax = 200
	VisitTextMax   = 1000
)

// MedicationStatus is what happened to a scheduled dose (HRC-002). Unrecorded
// means nobody recorded it, never that it was missed: the app cannot know.
type MedicationStatus string

const (
	MedicationStatusGiven      MedicationStatus = "given"
	MedicationStatusRefused    MedicationStatus = "refused"
	MedicationStatusSkipped    MedicationStatus = "skipped"
	MedicationStatusUnrecorded MedicationStatus = "unrecorded"
)

// MedicationStatuses lists every MedicationStatus.
var MedicationStatuses = []MedicationStatus{
	MedicationStatusGiven, MedicationStatusRefused, MedicationStatusSkipped, MedicationStatusUnrecorded,
}

func (m MedicationStatus) String() string { return string(m) }

// IsValidMedicationStatus reports whether s names a known dose status.
func IsValidMedicationStatus(s string) bool { return isValid(MedicationStatuses, s) }

// IsRecordableMedicationStatus reports whether a person can record s.
// Unrecorded is set only by the sweep.
func IsRecordableMedicationStatus(s string) bool {
	return s != string(MedicationStatusUnrecorded) && IsValidMedicationStatus(s)
}

// MealInstruction says when a medicine is taken relative to a meal.
type MealInstruction string

const (
	MealInstructionBefore MealInstruction = "before_meal"
	MealInstructionWith   MealInstruction = "with_meal"
	MealInstructionAfter  MealInstruction = "after_meal"
)

// MealInstructions lists every MealInstruction in display order.
var MealInstructions = []MealInstruction{MealInstructionBefore, MealInstructionWith, MealInstructionAfter}

func (m MealInstruction) String() string { return string(m) }

// IsValidMealInstruction reports whether s names a known meal instruction.
func IsValidMealInstruction(s string) bool { return isValid(MealInstructions, s) }

// Medication schedule rules (HRC-002).
const (
	// DoseEarly and DoseLate bound when a dose can be recorded.
	DoseEarly = 2 * time.Hour
	DoseLate  = 12 * time.Hour
	// DoseUnrecordedAfter is when an open dose reads "Belum dicatat" and the
	// owner is notified.
	DoseUnrecordedAfter = 60 * time.Minute
	// DoseSweepLookback is how far back the sweep looks for unrecorded doses.
	DoseSweepLookback = 24 * time.Hour

	MaxActiveMedicationPlans = 30
	MaxDoseTimes             = 6
	MedicationNameMax        = 100
	MedicationDoseMax        = 60
	MedicationNoteMax        = 300
	DoseNoteMax              = 200
	// DoseHistoryDays is how many past days an owner can list doses for.
	DoseHistoryDays = 7
)

// MaxMeasurements bounds owner-added weight and height rows per recipient.
// Their ranges are RecipientWeight and RecipientHeight, as on the profile.
const MaxMeasurements = 1000

// ChartMetric is one growth or vitals chart (PRD §6.12 HRC-005).
type ChartMetric string

const (
	ChartMetricWeight        ChartMetric = "weight"
	ChartMetricHeight        ChartMetric = "height"
	ChartMetricBloodPressure ChartMetric = "blood_pressure"
	ChartMetricTemperature   ChartMetric = "temperature"
	ChartMetricSpO2          ChartMetric = "spo2"
)

// ChartMetrics lists every ChartMetric in display order.
var ChartMetrics = []ChartMetric{
	ChartMetricWeight, ChartMetricHeight, ChartMetricBloodPressure,
	ChartMetricTemperature, ChartMetricSpO2,
}

// Valid reports whether m is a known chart metric.
func (m ChartMetric) Valid() bool { return isValid(ChartMetrics, string(m)) }
