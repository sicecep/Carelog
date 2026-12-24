package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/sicecep/carelog/internal/domain"
	"github.com/sicecep/carelog/internal/healthcrypto"
	"github.com/sicecep/carelog/internal/media"
	store "github.com/sicecep/carelog/internal/store/generated"
)

// HealthService holds the health card, consent and overview use cases
// (PRD §6.12, RFC §21).
type HealthService struct {
	Queries *store.Queries
	// Pool runs the medication transactions (edit, stop, record).
	Pool *pgxpool.Pool
	// Cipher is nil in development without HEALTH_DATA_KEYS; card and
	// overview then answer ErrHealthUnavailable.
	Cipher *healthcrypto.Cipher
	// Files stores health photos privately; nil refuses uploads with
	// ErrHealthStorageUnavailable (RFC §21.6).
	Files media.PrivateStore
	Now   func() time.Time
}

// Allergy is one allergy on the card.
type Allergy struct {
	Name     string `json:"name"`
	Reaction string `json:"reaction"`
}

// DoctorContact is the recipient's regular doctor.
type DoctorContact struct {
	Name  string `json:"name"`
	Place string `json:"place"`
	Phone string `json:"phone"`
}

// EmergencyContact is a person to call in an emergency.
type EmergencyContact struct {
	Name     string `json:"name"`
	Relation string `json:"relation"`
	Phone    string `json:"phone"`
}

// Insurance holds BPJS and one other insurer.
type Insurance struct {
	BPJSNumber  string `json:"bpjs_number"`
	OtherName   string `json:"other_name"`
	OtherNumber string `json:"other_number"`
}

// HealthCard is the decrypted content of health_cards.details_enc.
type HealthCard struct {
	AllergyStatus domain.AllergyStatus `json:"allergy_status"`
	Allergies     []Allergy            `json:"allergies"`
	Conditions    []string             `json:"conditions"`
	BloodType     string               `json:"blood_type"` // "" = not filled in
	Rhesus        string               `json:"rhesus"`
	Doctor        DoctorContact        `json:"doctor"`
	Contacts      []EmergencyContact   `json:"contacts"`
	Insurance     Insurance            `json:"insurance"`
	OtherNotes    string               `json:"other_notes"`
}

// StoredHealthCard is a card plus the version a later save must quote.
type StoredHealthCard struct {
	HealthCard
	UpdatedAt time.Time `json:"updated_at"`
	// Locked is set on a plan without health records: only the allergies
	// and emergency contacts are returned, the rest stays stored.
	Locked bool `json:"locked,omitempty"`
}

// freeCard keeps what every plan sees: allergies and emergency contacts.
func freeCard(c StoredHealthCard) *StoredHealthCard {
	card := HealthCard{AllergyStatus: c.AllergyStatus, Allergies: c.Allergies, Contacts: c.Contacts}
	// Same shape as a full card: lists are [], never null.
	normalizeHealthCard(&card)
	return &StoredHealthCard{HealthCard: card, UpdatedAt: c.UpdatedAt, Locked: true}
}

// OwnerContact is who a caregiver can call (PRD §21.3).
type OwnerContact struct {
	Name  string `json:"name"`
	Phone string `json:"phone"`
}

// HealthOverview is the health tab summary, safe for every role that can
// read health data.
type HealthOverview struct {
	ConsentRequired  bool                 `json:"consent_required"`
	CardUpdatedAt    *time.Time           `json:"card_updated_at"`
	AllergyStatus    domain.AllergyStatus `json:"allergy_status"`
	Allergies        []Allergy            `json:"allergies"`
	VaccinationCount int64                `json:"vaccination_count"`
	Medication       MedicationSummary    `json:"medication"`
	// HealthRecordsLocked is set on a plan without health records; the
	// counts, medication and visits are then left empty.
	HealthRecordsLocked bool `json:"health_records_locked"`
	// Visits is set for owners only (HRC-004 (5)).
	Visits *VisitSummary `json:"visits"`
	// Owner is set for caregivers only, and only when the owner has a phone.
	Owner *OwnerContact `json:"owner"`
}

// phonePattern accepts local and international numbers with the usual
// separators: "112", "(031) 123-4567", "+62 812-0000-0001".
var phonePattern = regexp.MustCompile(`^\+?[0-9(][0-9 ().-]{1,19}$`)

const minPhoneDigits = 3

func validPhone(s string) bool {
	if !phonePattern.MatchString(s) {
		return false
	}
	digits := 0
	for _, r := range s {
		if r >= '0' && r <= '9' {
			digits++
		}
	}
	return digits >= minPhoneDigits
}

func tooLong(s string, max int) bool { return utf8.RuneCountInString(s) > max }

// ValidateHealthCard trims every text field and drops fully empty rows, then
// checks the card. Lists come back non-nil so they encode as [].
func ValidateHealthCard(c *HealthCard) []RecipientError {
	normalizeHealthCard(c)
	var errs []RecipientError
	add := func(field, msg string) { errs = append(errs, RecipientError{Field: field, Message: msg}) }
	checkLen := func(field, value string, max int) {
		if tooLong(value, max) {
			add(field, fmt.Sprintf("must be at most %d characters", max))
		}
	}

	switch {
	case !domain.IsValidAllergyStatus(string(c.AllergyStatus)):
		add("allergy_status", "must be unknown, none or listed")
	case c.AllergyStatus == domain.AllergyStatusListed && len(c.Allergies) == 0:
		add("allergies", "add at least one allergy")
	case c.AllergyStatus != domain.AllergyStatusListed && len(c.Allergies) > 0:
		add("allergies", "must be empty unless allergy_status is listed")
	}
	if len(c.Allergies) > domain.MaxAllergies {
		add("allergies", fmt.Sprintf("at most %d allergies", domain.MaxAllergies))
	}
	for i, a := range c.Allergies {
		f := fmt.Sprintf("allergies[%d]", i)
		if a.Name == "" {
			add(f+".name", "required")
		}
		checkLen(f+".name", a.Name, domain.HealthNameMax)
		checkLen(f+".reaction", a.Reaction, domain.HealthReactionMax)
	}

	if len(c.Conditions) > domain.MaxConditions {
		add("conditions", fmt.Sprintf("at most %d conditions", domain.MaxConditions))
	}
	for i, cond := range c.Conditions {
		checkLen(fmt.Sprintf("conditions[%d]", i), cond, domain.HealthNameMax)
	}

	if c.BloodType != "" && !domain.IsValidBloodType(c.BloodType) {
		add("blood_type", "must be A, B, AB or O")
	}
	if c.Rhesus != "" {
		if !domain.IsValidRhesus(c.Rhesus) {
			add("rhesus", "must be positive or negative")
		} else if c.BloodType == "" {
			add("rhesus", "needs a blood type")
		}
	}

	checkLen("doctor.name", c.Doctor.Name, domain.HealthNameMax)
	checkLen("doctor.place", c.Doctor.Place, domain.HealthNameMax)
	if c.Doctor.Phone != "" && !validPhone(c.Doctor.Phone) {
		add("doctor.phone", "is not a valid phone number")
	}

	if len(c.Contacts) > domain.MaxEmergencyContacts {
		add("contacts", fmt.Sprintf("at most %d contacts", domain.MaxEmergencyContacts))
	}
	for i, ct := range c.Contacts {
		f := fmt.Sprintf("contacts[%d]", i)
		if ct.Name == "" {
			add(f+".name", "required")
		}
		checkLen(f+".name", ct.Name, domain.HealthNameMax)
		checkLen(f+".relation", ct.Relation, domain.HealthNameMax)
		if !validPhone(ct.Phone) {
			add(f+".phone", "is not a valid phone number")
		}
	}

	checkLen("insurance.bpjs_number", c.Insurance.BPJSNumber, domain.HealthNameMax)
	checkLen("insurance.other_name", c.Insurance.OtherName, domain.HealthNameMax)
	checkLen("insurance.other_number", c.Insurance.OtherNumber, domain.HealthNameMax)
	checkLen("other_notes", c.OtherNotes, domain.HealthOtherNotesMax)
	return errs
}

func normalizeHealthCard(c *HealthCard) {
	trim := strings.TrimSpace
	if c.AllergyStatus == "" {
		c.AllergyStatus = domain.AllergyStatusUnknown
	}
	allergies := make([]Allergy, 0, len(c.Allergies))
	for _, a := range c.Allergies {
		a = Allergy{Name: trim(a.Name), Reaction: trim(a.Reaction)}
		if a != (Allergy{}) {
			allergies = append(allergies, a)
		}
	}
	c.Allergies = allergies
	conditions := make([]string, 0, len(c.Conditions))
	for _, cond := range c.Conditions {
		if cond = trim(cond); cond != "" {
			conditions = append(conditions, cond)
		}
	}
	c.Conditions = conditions
	contacts := make([]EmergencyContact, 0, len(c.Contacts))
	for _, ct := range c.Contacts {
		ct = EmergencyContact{Name: trim(ct.Name), Relation: trim(ct.Relation), Phone: trim(ct.Phone)}
		if ct != (EmergencyContact{}) {
			contacts = append(contacts, ct)
		}
	}
	c.Contacts = contacts
	c.BloodType = trim(c.BloodType)
	c.Rhesus = trim(c.Rhesus)
	c.Doctor = DoctorContact{Name: trim(c.Doctor.Name), Place: trim(c.Doctor.Place), Phone: trim(c.Doctor.Phone)}
	c.Insurance = Insurance{
		BPJSNumber: trim(c.Insurance.BPJSNumber), OtherName: trim(c.Insurance.OtherName), OtherNumber: trim(c.Insurance.OtherNumber),
	}
	c.OtherNotes = trim(c.OtherNotes)
}

func healthCardAAD(a HealthActor) string { return "health_cards:" + a.RecipientID.String() }

// checkAccess runs the checks every card and overview method starts with,
// in order: role, cipher, recipient in workspace.
func (s *HealthService) checkAccess(ctx context.Context, a HealthActor, section HealthSection, write bool) error {
	if !CanAccessHealth(a.Role, section, write) {
		return ErrHealthForbidden
	}
	if section == HealthSectionMedication || section == HealthSectionVaccines || section == HealthSectionVisits {
		if err := s.requireHealthRecords(ctx, a); err != nil {
			return err
		}
	}
	if s.Cipher == nil {
		return ErrHealthUnavailable
	}
	_, err := requireRecipient(ctx, s.Queries, a, write)
	return err
}

// AcceptConsent records the owner's agreement to the current consent
// version. Accepting again is a no-op.
func (s *HealthService) AcceptConsent(ctx context.Context, a HealthActor) error {
	if !CanAccessHealth(a.Role, HealthSectionCard, true) {
		return ErrHealthForbidden
	}
	if _, err := requireRecipient(ctx, s.Queries, a, true); err != nil {
		return err
	}
	err := s.Queries.UpsertHealthConsent(ctx, store.UpsertHealthConsentParams{
		WorkspaceID: a.WorkspaceID,
		RecipientID: a.RecipientID,
		UserID:      pgtype.UUID{Bytes: a.UserID, Valid: true},
		Version:     domain.HealthConsentVersion,
	})
	if err != nil {
		return fmt.Errorf("accept health consent: %w", err)
	}
	return nil
}

// Card returns the decrypted card, or nil when none has been saved yet.
func (s *HealthService) Card(ctx context.Context, a HealthActor) (*StoredHealthCard, error) {
	if err := s.checkAccess(ctx, a, HealthSectionCard, false); err != nil {
		return nil, err
	}
	card, err := s.loadCard(ctx, a)
	if err != nil || card == nil {
		return card, err
	}
	allowed, err := s.healthRecordsAllowed(ctx, a.WorkspaceID)
	if err != nil {
		return nil, err
	}
	if !allowed {
		return freeCard(*card), nil
	}
	return card, nil
}

func (s *HealthService) loadCard(ctx context.Context, a HealthActor) (*StoredHealthCard, error) {
	row, err := s.Queries.GetHealthCard(ctx, store.GetHealthCardParams{WorkspaceID: a.WorkspaceID, RecipientID: a.RecipientID})
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("get health card: %w", err)
	}
	plain, err := s.Cipher.Open(row.DetailsEnc, healthCardAAD(a))
	if err != nil {
		// IDs only: the error never contains health data, but keep the log
		// line free of anything but the row it concerns.
		slog.Error("health card cannot be decrypted", "recipient_id", a.RecipientID)
		return nil, ErrHealthCardUnreadable
	}
	var card HealthCard
	if err := json.Unmarshal(plain, &card); err != nil {
		// Not wrapped or logged: a JSON error can quote the decrypted values.
		slog.Error("health card cannot be decoded", "recipient_id", a.RecipientID)
		return nil, ErrHealthCardUnreadable
	}
	normalizeHealthCard(&card)
	return &StoredHealthCard{HealthCard: card, UpdatedAt: row.UpdatedAt.Time}, nil
}

// SaveCard replaces the card. expected is the UpdatedAt the client loaded,
// nil for the first save; a mismatch returns ErrHealthCardChanged.
func (s *HealthService) SaveCard(ctx context.Context, a HealthActor, card HealthCard, expected *time.Time) (*StoredHealthCard, error) {
	return s.saveCard(ctx, a, card, expected, false)
}

// SaveCardPartial changes only the allergies and emergency contacts, keeping
// every other stored field. The client edited a locked (Free) card: if the
// plan was upgraded meanwhile, a full save would blank the fields it never
// saw.
func (s *HealthService) SaveCardPartial(ctx context.Context, a HealthActor, card HealthCard, expected *time.Time) (*StoredHealthCard, error) {
	return s.saveCard(ctx, a, card, expected, true)
}

func (s *HealthService) saveCard(ctx context.Context, a HealthActor, card HealthCard, expected *time.Time, partial bool) (*StoredHealthCard, error) {
	if err := s.checkAccess(ctx, a, HealthSectionCard, true); err != nil {
		return nil, err
	}
	if err := requireConsent(ctx, s.Queries, a); err != nil {
		return nil, err
	}
	allowed, err := s.healthRecordsAllowed(ctx, a.WorkspaceID)
	if err != nil {
		return nil, err
	}
	if !allowed || partial {
		// Only allergies and contacts can change; the locked fields keep
		// what is stored, so an upgrade shows them again.
		card, err = s.mergeFreeCard(ctx, a, card)
		if err != nil {
			return nil, err
		}
	}
	if errs := ValidateHealthCard(&card); len(errs) > 0 {
		return nil, ErrValidation{Errors: errs}
	}
	plain, err := json.Marshal(card)
	if err != nil {
		return nil, fmt.Errorf("encode health card: %w", err)
	}
	sealed, err := s.Cipher.Seal(plain, healthCardAAD(a))
	if err != nil {
		return nil, fmt.Errorf("seal health card: %w", err)
	}
	updatedBy := pgtype.UUID{Bytes: a.UserID, Valid: true}

	// The version comes from this write's own RETURNING. Reading the row
	// again could pick up another device's newer version, and the next save
	// would then silently overwrite that device's change.
	var version pgtype.Timestamptz
	if expected == nil {
		version, err = s.Queries.InsertHealthCard(ctx, store.InsertHealthCardParams{
			RecipientID: a.RecipientID, WorkspaceID: a.WorkspaceID, DetailsEnc: sealed, UpdatedBy: updatedBy,
		})
	} else {
		version, err = s.Queries.UpdateHealthCard(ctx, store.UpdateHealthCardParams{
			DetailsEnc:        sealed,
			UpdatedBy:         updatedBy,
			WorkspaceID:       a.WorkspaceID,
			RecipientID:       a.RecipientID,
			ExpectedUpdatedAt: pgtype.Timestamptz{Time: expected.Truncate(time.Microsecond), Valid: true},
		})
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, ErrHealthCardChanged
	}
	if err != nil {
		return nil, fmt.Errorf("save health card: %w", err)
	}
	out := &StoredHealthCard{HealthCard: card, UpdatedAt: version.Time}
	if !allowed {
		return freeCard(*out), nil
	}
	return out, nil
}

// mergeFreeCard puts the input's allergies and contacts onto the stored
// card, or onto an empty one for a first save.
func (s *HealthService) mergeFreeCard(ctx context.Context, a HealthActor, in HealthCard) (HealthCard, error) {
	stored, err := s.loadCard(ctx, a)
	if err != nil {
		return HealthCard{}, err
	}
	var out HealthCard
	if stored != nil {
		out = stored.HealthCard
	}
	out.AllergyStatus = in.AllergyStatus
	out.Allergies = in.Allergies
	out.Contacts = in.Contacts
	return out, nil
}

// Overview is the health tab summary. A card that cannot be decrypted is an
// error, never an empty card: "no allergies" would be dangerous.
func (s *HealthService) Overview(ctx context.Context, a HealthActor) (HealthOverview, error) {
	if err := s.checkAccess(ctx, a, HealthSectionOverview, false); err != nil {
		return HealthOverview{}, err
	}
	hasConsent, err := s.Queries.HasHealthConsent(ctx, store.HasHealthConsentParams{
		WorkspaceID: a.WorkspaceID, RecipientID: a.RecipientID, Version: domain.HealthConsentVersion,
	})
	if err != nil {
		return HealthOverview{}, fmt.Errorf("check health consent: %w", err)
	}
	ov := HealthOverview{
		ConsentRequired: !hasConsent,
		AllergyStatus:   domain.AllergyStatusUnknown,
		Allergies:       []Allergy{},
	}
	card, err := s.loadCard(ctx, a)
	if err != nil {
		return HealthOverview{}, err
	}
	if card != nil {
		updated := card.UpdatedAt
		ov.CardUpdatedAt = &updated
		ov.AllergyStatus = card.AllergyStatus
		ov.Allergies = card.Allergies
	}
	allowed, err := s.healthRecordsAllowed(ctx, a.WorkspaceID)
	if err != nil {
		return HealthOverview{}, err
	}
	if a.Role == domain.RoleCaregiver {
		ov.Owner, err = s.ownerContact(ctx, a)
		if err != nil {
			return HealthOverview{}, err
		}
	}
	if !allowed {
		ov.HealthRecordsLocked = true
		return ov, nil
	}
	ov.VaccinationCount, err = s.Queries.CountVaccinations(ctx, store.CountVaccinationsParams{
		WorkspaceID: a.WorkspaceID, RecipientID: a.RecipientID,
	})
	if err != nil {
		return HealthOverview{}, fmt.Errorf("count vaccinations: %w", err)
	}
	ov.Medication, err = s.medicationSummary(ctx, a)
	if err != nil {
		return HealthOverview{}, err
	}
	if CanAccessHealth(a.Role, HealthSectionVisits, false) {
		ov.Visits, err = s.visitSummary(ctx, a)
		if err != nil {
			return HealthOverview{}, err
		}
	}
	return ov, nil
}

func (s *HealthService) ownerContact(ctx context.Context, a HealthActor) (*OwnerContact, error) {
	row, err := s.Queries.GetWorkspaceOwnerContact(ctx, a.WorkspaceID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("get owner contact: %w", err)
	}
	if !row.Phone.Valid || row.Phone.String == "" {
		return nil, nil
	}
	return &OwnerContact{Name: row.FullName, Phone: row.Phone.String}, nil
}
