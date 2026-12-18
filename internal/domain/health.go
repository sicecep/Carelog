package domain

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
)
