// Package domain holds the shared vocabulary of CareLog: the enumerated values
// that appear in database CHECK constraints, API payloads and UI labels.
//
// This file is the single source of truth. The TypeScript mirror consumed by the
// web app is rendered from these values by cmd/gen-constants — never edit that
// file by hand, and run `make generate` after changing anything here.
//
//go:generate go run ../../cmd/gen-constants -out ../../web/src/lib/constants.generated.ts
package domain

// Role is a member's role within a workspace. It governs authorization for every
// workspace-scoped request (RFC §8.6).
type Role string

const (
	RoleOwner     Role = "owner"
	RoleCaregiver Role = "caregiver"
	RoleViewer    Role = "viewer"
)

// Roles lists every valid Role in display order.
var Roles = []Role{RoleOwner, RoleCaregiver, RoleViewer}

func (r Role) String() string { return string(r) }

// IsValidRole reports whether s names a known role.
func IsValidRole(s string) bool { return isValid(Roles, s) }

// CareType describes the kind of care a recipient receives.
type CareType string

const (
	CareTypeChild   CareType = "child"
	CareTypeInfant  CareType = "infant"
	CareTypeElderly CareType = "elderly"
	CareTypePatient CareType = "patient"
)

// CareTypes lists every valid CareType in display order.
var CareTypes = []CareType{CareTypeChild, CareTypeInfant, CareTypeElderly, CareTypePatient}

func (c CareType) String() string { return string(c) }

// IsValidCareType reports whether s names a known care type.
func IsValidCareType(s string) bool { return isValid(CareTypes, s) }

// Module is a section of the daily report that a care recipient's profile has
// switched on. Modules are code, not user data: the set is fixed here and the
// per-recipient selection is stored as a JSONB array of these values on
// care_recipients.enabled_modules.
//
// Module values deliberately mirror the LogCategory vocabulary minus "other",
// which is a catch-all for entries rather than a toggleable report section.
type Module string

const (
	ModuleMeal       Module = "meal"
	ModuleSleep      Module = "sleep"
	ModuleDiaper     Module = "diaper"
	ModuleMedication Module = "medication"
	ModuleActivity   Module = "activity"
	ModuleMood       Module = "mood"
	ModuleHealth     Module = "health"
	ModuleLearning   Module = "learning"
	ModuleTherapy    Module = "therapy"
	ModuleNote       Module = "note"
)

// Modules lists every valid Module in display order.
var Modules = []Module{
	ModuleMeal, ModuleSleep, ModuleDiaper, ModuleMedication, ModuleActivity,
	ModuleMood, ModuleHealth, ModuleLearning, ModuleTherapy, ModuleNote,
}

func (m Module) String() string { return string(m) }

// IsValidModule reports whether s names a known module.
func IsValidModule(s string) bool { return isValid(Modules, s) }

// defaultModules holds the modules pre-selected when a profile of each care type
// is created. They are a suggestion only: the owner may switch on any module
// for any care type (an elderly parent may need the diaper log, a child may
// need medication), so the server validates modules against Modules, not
// against this map.
var defaultModules = map[CareType][]Module{
	CareTypeInfant: {
		ModuleMeal, ModuleSleep, ModuleDiaper, ModuleHealth, ModuleMood, ModuleNote,
	},
	CareTypeChild: {
		ModuleMeal, ModuleSleep, ModuleActivity, ModuleLearning, ModuleMood,
		ModuleHealth, ModuleNote,
	},
	CareTypeElderly: {
		ModuleMeal, ModuleMedication, ModuleHealth, ModuleMood, ModuleActivity,
		ModuleNote,
	},
	CareTypePatient: {
		ModuleMedication, ModuleHealth, ModuleTherapy, ModuleNote, ModuleMeal,
		ModuleMood,
	},
}

// DefaultModulesForCareType returns the modules enabled by default for a care
// type, and whether the care type is known. The returned slice is a copy, so
// callers cannot mutate the shared defaults.
func DefaultModulesForCareType(c CareType) ([]Module, bool) {
	mods, ok := defaultModules[c]
	if !ok {
		return nil, false
	}
	out := make([]Module, len(mods))
	copy(out, mods)
	return out, true
}

// Gender is a care recipient's gender. Optional on the profile; the values
// mirror the CHECK constraint on care_recipients.gender.
type Gender string

const (
	GenderMale   Gender = "male"
	GenderFemale Gender = "female"
	GenderOther  Gender = "other"
)

// Genders lists every valid Gender in display order.
var Genders = []Gender{GenderMale, GenderFemale, GenderOther}

func (g Gender) String() string { return string(g) }

// IsValidGender reports whether s names a known gender.
func IsValidGender(s string) bool { return isValid(Genders, s) }

// MeasurementRange is the inclusive range an optional profile measurement
// accepts, in Unit. The bounds match the CHECK constraints on
// care_recipients, so the API rejects a bad value with a 400 before the
// database would.
type MeasurementRange struct {
	Min  float64
	Max  float64
	Unit string
}

// Contains reports whether v lies within the range.
func (r MeasurementRange) Contains(v float64) bool { return v >= r.Min && v <= r.Max }

// RecipientWeight bounds care_recipients.weight_kg: from a premature newborn
// to the heaviest adult the vitals log accepts.
var RecipientWeight = MeasurementRange{Min: 0.5, Max: 300, Unit: "kg"}

// RecipientHeight bounds care_recipients.height_cm: from a premature newborn
// to a very tall adult.
var RecipientHeight = MeasurementRange{Min: 20, Max: 250, Unit: "cm"}

// LogCategory is the category of a single report entry.
type LogCategory string

const (
	LogCategoryMeal       LogCategory = "meal"
	LogCategorySleep      LogCategory = "sleep"
	LogCategoryDiaper     LogCategory = "diaper"
	LogCategoryMedication LogCategory = "medication"
	LogCategoryActivity   LogCategory = "activity"
	LogCategoryMood       LogCategory = "mood"
	LogCategoryHealth     LogCategory = "health"
	LogCategoryLearning   LogCategory = "learning"
	LogCategoryTherapy    LogCategory = "therapy"
	LogCategoryNote       LogCategory = "note"
	LogCategoryOther      LogCategory = "other"
)

// LogCategories lists every valid LogCategory in display order.
var LogCategories = []LogCategory{
	LogCategoryMeal, LogCategorySleep, LogCategoryDiaper, LogCategoryMedication,
	LogCategoryActivity, LogCategoryMood, LogCategoryHealth, LogCategoryLearning,
	LogCategoryTherapy, LogCategoryNote, LogCategoryOther,
}

func (c LogCategory) String() string { return string(c) }

// IsValidLogCategory reports whether s names a known log category.
func IsValidLogCategory(s string) bool { return isValid(LogCategories, s) }

// LogSubcategory is the sub-classification of a report entry.
type LogSubcategory string

const (
	// Meal
	SubcategoryMealBreakfast LogSubcategory = "breakfast"
	SubcategoryMealLunch     LogSubcategory = "lunch"
	SubcategoryMealDinner    LogSubcategory = "dinner"
	SubcategoryMealSnack     LogSubcategory = "snack"
	SubcategoryMealMilk      LogSubcategory = "milk"
	SubcategoryMealFormula   LogSubcategory = "formula"

	// Medication
	SubcategoryMedVitaminD     LogSubcategory = "vitamin_d"
	SubcategoryMedIron         LogSubcategory = "iron"
	SubcategoryMedMultivitamin LogSubcategory = "multivitamin"
	SubcategoryMedCustom       LogSubcategory = "custom"

	// Activity
	SubcategoryActivityOutdoor     LogSubcategory = "outdoor_play"
	SubcategoryActivityIndoor      LogSubcategory = "indoor_play"
	SubcategoryActivityReading     LogSubcategory = "reading"
	SubcategoryActivityTV          LogSubcategory = "tv"
	SubcategoryActivityBath        LogSubcategory = "bath"
	SubcategoryActivityWalk        LogSubcategory = "walk"
	SubcategoryActivityEducational LogSubcategory = "educational_toy"
	SubcategoryActivityDrawing     LogSubcategory = "drawing"
	SubcategoryActivitySinging     LogSubcategory = "singing"

	// Sleep
	SubcategorySleepMorning   LogSubcategory = "morning_nap"
	SubcategorySleepAfternoon LogSubcategory = "afternoon_nap"
	SubcategorySleepNight     LogSubcategory = "night_sleep"

	// Diaper
	SubcategoryDiaperWet   LogSubcategory = "wet"
	SubcategoryDiaperDirty LogSubcategory = "dirty"
	SubcategoryDiaperBoth  LogSubcategory = "both"
	SubcategoryDiaperDry   LogSubcategory = "dry"

	// Mood
	SubcategoryMoodHappy     LogSubcategory = "happy"
	SubcategoryMoodCalm      LogSubcategory = "calm"
	SubcategoryMoodFussy     LogSubcategory = "fussy"
	SubcategoryMoodCrying    LogSubcategory = "crying"
	SubcategoryMoodSleepy    LogSubcategory = "sleepy"
	SubcategoryMoodIrritable LogSubcategory = "irritable"

	// Health
	SubcategoryHealthSneezing LogSubcategory = "sneezing"
	SubcategoryHealthCoughing LogSubcategory = "coughing"
	SubcategoryHealthVomiting LogSubcategory = "vomiting"
	SubcategoryHealthRash     LogSubcategory = "rash"
	SubcategoryHealthNormal   LogSubcategory = "normal"

	// Health vitals (CGR-009 / HLT-001). Quantitative measurements, unlike the
	// symptom subcategories above: each carries a structured value_json and is
	// range-checked before it can be stored.
	SubcategoryHealthTemperature   LogSubcategory = "temperature"
	SubcategoryHealthBloodPressure LogSubcategory = "blood_pressure"
	SubcategoryHealthSpO2          LogSubcategory = "spo2"
	SubcategoryHealthWeight        LogSubcategory = "weight"
)

func (s LogSubcategory) String() string { return string(s) }

var subcategories = map[LogCategory][]LogSubcategory{
	LogCategoryMeal: {
		SubcategoryMealBreakfast, SubcategoryMealLunch, SubcategoryMealDinner,
		SubcategoryMealSnack, SubcategoryMealMilk, SubcategoryMealFormula,
	},
	LogCategoryMedication: {
		SubcategoryMedVitaminD, SubcategoryMedIron, SubcategoryMedMultivitamin,
		SubcategoryMedCustom,
	},
	LogCategoryActivity: {
		SubcategoryActivityOutdoor, SubcategoryActivityIndoor, SubcategoryActivityReading,
		SubcategoryActivityTV, SubcategoryActivityBath, SubcategoryActivityWalk,
		SubcategoryActivityEducational, SubcategoryActivityDrawing, SubcategoryActivitySinging,
	},
	LogCategorySleep: {
		SubcategorySleepMorning, SubcategorySleepAfternoon, SubcategorySleepNight,
	},
	LogCategoryDiaper: {
		SubcategoryDiaperWet, SubcategoryDiaperDirty, SubcategoryDiaperBoth,
		SubcategoryDiaperDry,
	},
	LogCategoryMood: {
		SubcategoryMoodHappy, SubcategoryMoodCalm, SubcategoryMoodFussy,
		SubcategoryMoodCrying, SubcategoryMoodSleepy, SubcategoryMoodIrritable,
	},
	LogCategoryHealth: {
		SubcategoryHealthSneezing, SubcategoryHealthCoughing, SubcategoryHealthVomiting,
		SubcategoryHealthRash, SubcategoryHealthNormal,
		SubcategoryHealthTemperature, SubcategoryHealthBloodPressure,
		SubcategoryHealthSpO2, SubcategoryHealthWeight,
	},
}

// VitalField is one numeric measurement inside a vital reading.
type VitalField string

const (
	VitalFieldValue     VitalField = "value"     // single-number vitals
	VitalFieldSystolic  VitalField = "systolic"  // blood pressure
	VitalFieldDiastolic VitalField = "diastolic" // blood pressure
)

// VitalSpec describes a vital sign (CGR-009 / HLT-001): the fields its
// value_json must carry, and the inclusive numeric range each field accepts.
//
// Ranges come from the PRD (HLT-001): Temperature 34.0–42.0 °C, SpO2 70–100 %,
// Weight 1–300 kg. The PRD gives no blood-pressure bounds, so systolic and
// diastolic use clinically sane envelopes (40–300 / 20–200 mmHg) wide enough
// to never reject a real reading, tight enough to catch a swapped/typo value.
// Systolic must additionally exceed diastolic — enforced by the service, not
// expressible as per-field ranges.
type VitalSpec struct {
	Subcategory LogSubcategory
	// Fields is the exact set value_json must provide, in order.
	Fields []VitalField
	Min    map[VitalField]float64
	Max    map[VitalField]float64
	// Unit is the display unit, shared by API responses and the tsgen mirror.
	Unit string
}

// VitalSpecs is the vitals table, keyed by subcategory.
var VitalSpecs = map[LogSubcategory]VitalSpec{
	SubcategoryHealthTemperature: {
		Subcategory: SubcategoryHealthTemperature,
		Fields:      []VitalField{VitalFieldValue},
		Min:         map[VitalField]float64{VitalFieldValue: 34.0},
		Max:         map[VitalField]float64{VitalFieldValue: 42.0},
		Unit:        "°C",
	},
	SubcategoryHealthBloodPressure: {
		Subcategory: SubcategoryHealthBloodPressure,
		Fields:      []VitalField{VitalFieldSystolic, VitalFieldDiastolic},
		Min: map[VitalField]float64{
			VitalFieldSystolic: 40, VitalFieldDiastolic: 20,
		},
		Max: map[VitalField]float64{
			VitalFieldSystolic: 300, VitalFieldDiastolic: 200,
		},
		Unit: "mmHg",
	},
	SubcategoryHealthSpO2: {
		Subcategory: SubcategoryHealthSpO2,
		Fields:      []VitalField{VitalFieldValue},
		Min:         map[VitalField]float64{VitalFieldValue: 70},
		Max:         map[VitalField]float64{VitalFieldValue: 100},
		Unit:        "%",
	},
	SubcategoryHealthWeight: {
		Subcategory: SubcategoryHealthWeight,
		Fields:      []VitalField{VitalFieldValue},
		Min:         map[VitalField]float64{VitalFieldValue: 1},
		Max:         map[VitalField]float64{VitalFieldValue: 300},
		Unit:        "kg",
	},
}

// VitalSubcategories lists the vital subcategories in display order.
var VitalSubcategories = []LogSubcategory{
	SubcategoryHealthTemperature, SubcategoryHealthBloodPressure,
	SubcategoryHealthSpO2, SubcategoryHealthWeight,
}

// IsVitalSubcategory reports whether a health subcategory is a quantitative
// vital rather than a qualitative symptom.
func IsVitalSubcategory(s LogSubcategory) bool {
	_, ok := VitalSpecs[s]
	return ok
}

// LogSubcategoriesFor returns the valid subcategories for a category.
func LogSubcategoriesFor(c LogCategory) []LogSubcategory {
	subs := subcategories[c]
	if subs == nil {
		return nil
	}
	out := make([]LogSubcategory, len(subs))
	copy(out, subs)
	return out
}

// IsValidLogSubcategoryFor reports whether sub is a known subcategory for c.
func IsValidLogSubcategoryFor(c LogCategory, sub string) bool {
	subs, ok := subcategories[c]
	if !ok {
		return sub == "" // categories without subs only allow empty
	}
	return isValid(subs, sub)
}

// MaxNoteLength is the maximum allowed length for a note entry (LOG-005).
const MaxNoteLength = 500

// IncidentType classifies a reported incident.
type IncidentType string

const (
	IncidentTypeFall          IncidentType = "fall"
	IncidentTypeInjury        IncidentType = "injury"
	IncidentTypeMedical       IncidentType = "medical"
	IncidentTypeBehavioral    IncidentType = "behavioral"
	IncidentTypeEnvironmental IncidentType = "environmental"
	IncidentTypeOther         IncidentType = "other"
)

// IncidentTypes lists every valid IncidentType in display order.
var IncidentTypes = []IncidentType{
	IncidentTypeFall, IncidentTypeInjury, IncidentTypeMedical,
	IncidentTypeBehavioral, IncidentTypeEnvironmental, IncidentTypeOther,
}

func (i IncidentType) String() string { return string(i) }

// IsValidIncidentType reports whether s names a known incident type.
func IsValidIncidentType(s string) bool { return isValid(IncidentTypes, s) }

// Severity ranks how serious an incident is, ascending.
type Severity string

const (
	SeverityLow       Severity = "low"
	SeverityMedium    Severity = "medium"
	SeverityHigh      Severity = "high"
	SeverityEmergency Severity = "emergency"
)

// Severities lists every valid Severity from least to most severe.
var Severities = []Severity{SeverityLow, SeverityMedium, SeverityHigh, SeverityEmergency}

func (s Severity) String() string { return string(s) }

// IsValidSeverity reports whether s names a known severity.
func IsValidSeverity(s string) bool { return isValid(Severities, s) }

// Rank returns the severity's position in the ordered Severities list, so
// callers can compare urgency without hard-coding the ordering. Unknown values
// rank -1.
func (s Severity) Rank() int {
	for i, known := range Severities {
		if known == s {
			return i
		}
	}
	return -1
}

// IsUrgent reports whether an incident of this severity must break through
// ambient attention (OWN-012 / INC-004): high and emergency do, low and
// medium do not. Single source of truth for the tier split — email subject
// urgency, alert banner colour, and push eligibility all read this, so the
// three can never drift apart. An unknown severity (rank -1) is treated as
// urgent: failing loud on bad data beats silently under-notifying a parent.
func (s Severity) IsUrgent() bool {
	rank := s.Rank()
	if rank < 0 {
		return true
	}
	return rank >= SeverityHigh.Rank()
}

// Incident description length (INC-002). An urgent report (high, emergency)
// is often written mid-crisis, so it needs only a few words
// (docs/design/incident-sheet.md §2, decided 2026-12-03).
const (
	IncidentDescriptionMin       = 20
	IncidentDescriptionMinUrgent = 5
	IncidentDescriptionMax       = 1000
)

// MinDescriptionLength is the shortest incident description accepted for
// this severity.
func (s Severity) MinDescriptionLength() int {
	if s.IsUrgent() {
		return IncidentDescriptionMinUrgent
	}
	return IncidentDescriptionMin
}

// ReportStatus is the lifecycle state of a daily report.
type ReportStatus string

const (
	ReportStatusDraft        ReportStatus = "draft"
	ReportStatusSubmitted    ReportStatus = "submitted"
	ReportStatusAcknowledged ReportStatus = "acknowledged"
)

// ReportStatuses lists every valid ReportStatus in lifecycle order.
var ReportStatuses = []ReportStatus{
	ReportStatusDraft, ReportStatusSubmitted, ReportStatusAcknowledged,
}

func (s ReportStatus) String() string { return string(s) }

// IsValidReportStatus reports whether s names a known report status.
func IsValidReportStatus(s string) bool { return isValid(ReportStatuses, s) }

// ContributorRole records which hat a contributor wore when filing a report.
// It is a deliberate subset of Role: viewers never contribute (RFC §10.1).
type ContributorRole string

const (
	ContributorRoleCaregiver ContributorRole = "caregiver"
	ContributorRoleOwner     ContributorRole = "owner"
)

// ContributorRoles lists every valid ContributorRole.
var ContributorRoles = []ContributorRole{ContributorRoleCaregiver, ContributorRoleOwner}

func (c ContributorRole) String() string { return string(c) }

// IsValidContributorRole reports whether s names a known contributor role.
func IsValidContributorRole(s string) bool { return isValid(ContributorRoles, s) }

// ReportType distinguishes a full entry-by-entry report from a short summary.
type ReportType string

const (
	ReportTypeDetailed ReportType = "detailed"
	ReportTypeSummary  ReportType = "summary"
)

// ReportTypes lists every valid ReportType.
var ReportTypes = []ReportType{ReportTypeDetailed, ReportTypeSummary}

func (r ReportType) String() string { return string(r) }

// IsValidReportType reports whether s names a known report type.
func IsValidReportType(s string) bool { return isValid(ReportTypes, s) }

// Plan is a workspace's subscription tier.
type Plan string

const (
	PlanFree    Plan = "free"
	PlanStarter Plan = "starter"
	PlanPro     Plan = "pro"
)

// Plans lists every valid Plan from cheapest to most capable.
var Plans = []Plan{PlanFree, PlanStarter, PlanPro}

func (p Plan) String() string { return string(p) }

// IsValidPlan reports whether s names a known plan.
func IsValidPlan(s string) bool { return isValid(Plans, s) }

// Locale is a supported UI and email language. Bahasa Indonesia is the default.
type Locale string

const (
	LocaleID Locale = "id"
	LocaleEN Locale = "en"
)

// Locales lists every supported Locale, default first.
var Locales = []Locale{LocaleID, LocaleEN}

// DefaultLocale is used whenever a user has expressed no preference.
const DefaultLocale = LocaleID

func (l Locale) String() string { return string(l) }

// IsValidLocale reports whether s names a supported locale.
func IsValidLocale(s string) bool { return isValid(Locales, s) }

// TaskStatus is the lifecycle state of an assigned task (OWN-006 / TSK-002).
// The values mirror the CHECK constraint on tasks.status.
type TaskStatus string

const (
	TaskStatusTodo       TaskStatus = "todo"
	TaskStatusInProgress TaskStatus = "in_progress"
	TaskStatusDone       TaskStatus = "done"
)

// TaskStatuses lists every valid TaskStatus in lifecycle order. The order is
// meaningful: the caregiver UI advances a task by stepping to the next entry,
// so reordering this slice reorders the tap-through flow.
var TaskStatuses = []TaskStatus{TaskStatusTodo, TaskStatusInProgress, TaskStatusDone}

func (t TaskStatus) String() string { return string(t) }

// IsValidTaskStatus reports whether s names a known task status.
func IsValidTaskStatus(s string) bool { return isValid(TaskStatuses, s) }

// IsOpen reports whether a task still needs work. Single source of truth for
// "does this count against the caregiver's outstanding list" — the same role
// Severity.IsUrgent plays for incidents, so a future fourth status only has to
// be classified here rather than in every caller.
func (t TaskStatus) IsOpen() bool { return t != TaskStatusDone }

// NextTaskStatus returns the status that follows t in the lifecycle, and
// whether one exists. Done is terminal via this path: reopening a finished
// task is an explicit action, never the result of one more tap on a tile the
// caregiver already completed.
func NextTaskStatus(t TaskStatus) (TaskStatus, bool) {
	for i, s := range TaskStatuses {
		if s == t && i+1 < len(TaskStatuses) {
			return TaskStatuses[i+1], true
		}
	}
	return t, false
}

// NotificationType discriminates in-app notifications (NOT-002). The value is
// stored in notifications.type and drives the icon and deep link the UI picks,
// so adding a producer means adding a constant here rather than inventing a
// string at the call site.
type NotificationType string

const (
	// NotificationTaskOverdue is TSK-003: a task's due moment passed while it
	// was still not done.
	NotificationTaskOverdue NotificationType = "task_overdue"
	// NotificationCaregiverNewDevice tells the owner a caregiver signed in
	// from a device not seen before (login revamp §5.3).
	NotificationCaregiverNewDevice NotificationType = "caregiver_new_device"
	// NotificationCaregiverPINLocked tells the owner a caregiver's account
	// locked after repeated wrong PINs (§6).
	NotificationCaregiverPINLocked NotificationType = "caregiver_pin_locked"
	// NotificationUsernameChanged tells a caregiver the owner changed their
	// login username (D6, §5.2).
	NotificationUsernameChanged NotificationType = "username_changed"
	// NotificationMedicationUnrecorded: a dose still not recorded 60 minutes
	// after its time (HRC-002 criterion 7).
	NotificationMedicationUnrecorded NotificationType = "medication_unrecorded"
	// NotificationMedicationNotGiven: a dose recorded as refused or skipped
	// (HRC-002 criterion 8).
	NotificationMedicationNotGiven NotificationType = "medication_not_given"
	// NotificationHealthVisitUpcoming: a doctor's check-up is tomorrow
	// (HRC-004). Sent to owners from 09.00 workspace time the day before.
	NotificationHealthVisitUpcoming NotificationType = "health_visit_upcoming"
)

// NotificationTypes lists every valid NotificationType.
var NotificationTypes = []NotificationType{
	NotificationTaskOverdue,
	NotificationCaregiverNewDevice,
	NotificationCaregiverPINLocked,
	NotificationUsernameChanged,
	NotificationMedicationUnrecorded,
	NotificationMedicationNotGiven,
	NotificationHealthVisitUpcoming,
}

func (n NotificationType) String() string { return string(n) }

// IsValidNotificationType reports whether s names a known notification type.
func IsValidNotificationType(s string) bool { return isValid(NotificationTypes, s) }

// PlanLimit captures the quota a plan grants. A nil field means unlimited, which
// mirrors the NULL columns in the plan_configs table (RFC §4.2).
type PlanLimit struct {
	MaxRecipients  *int `json:"maxRecipients"`
	MaxCaregivers  *int `json:"maxCaregivers"`
	HistoryDays    *int `json:"historyDays"`
	StorageMB      *int `json:"storageMB"`
	MaxBackfillDay int  `json:"maxBackfillDays"`
	// HealthSummary unlocks the health summary for the doctor (PRD §6.12).
	HealthSummary bool `json:"healthSummary"`
	// HealthRecords unlocks the medication schedule, vaccines, doctor visits
	// and the health card beyond allergies and emergency contacts, which
	// every plan keeps (plan gating, 2026-12-24).
	HealthRecords bool `json:"healthRecords"`
	// Shifts unlocks shift check-in and check-out, the handoff and the
	// shift history (Pro only, 2026-12-24).
	Shifts bool `json:"shifts"`
	// TimelineExport unlocks the Linimasa PDF export.
	TimelineExport bool `json:"timelineExport"`
}

// PlanLimits mirrors the seeded rows of the plan_configs table. The database
// remains the runtime authority; this map exists so the API and the UI can agree
// on limits without a round trip, and so drift is caught by tests.
var PlanLimits = map[Plan]PlanLimit{
	PlanFree: {
		MaxRecipients:  intPtr(2),
		MaxCaregivers:  intPtr(3),
		HistoryDays:    intPtr(7),
		StorageMB:      intPtr(500),
		MaxBackfillDay: 1,
	},
	PlanStarter: {
		MaxRecipients:  intPtr(5),
		MaxCaregivers:  intPtr(10),
		HistoryDays:    intPtr(90),
		StorageMB:      intPtr(5120),
		MaxBackfillDay: 3,
		HealthSummary:  true,
		HealthRecords:  true,
		TimelineExport: true,
	},
	PlanPro: {
		MaxRecipients:  intPtr(10),
		MaxCaregivers:  nil,
		HistoryDays:    nil,
		StorageMB:      intPtr(20480),
		MaxBackfillDay: 7,
		HealthSummary:  true,
		HealthRecords:  true,
		Shifts:         true,
		TimelineExport: true,
	},
}

// LimitsFor returns the quota for a plan and whether the plan is known.
func LimitsFor(p Plan) (PlanLimit, bool) {
	l, ok := PlanLimits[p]
	return l, ok
}

func intPtr(i int) *int { return &i }

// isValid reports whether s equals one of the known values. The ~string
// constraint lets every enum in this package share one implementation.
func isValid[T ~string](known []T, s string) bool {
	for _, k := range known {
		if string(k) == s {
			return true
		}
	}
	return false
}
