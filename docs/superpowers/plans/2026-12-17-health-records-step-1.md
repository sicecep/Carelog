# Health Records Step 1 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Stop sending `medical_notes` to clients, then ship the health card and a notes-only vaccine history in a new "Kesehatan" tab.

**Architecture:** A `HealthService` in `internal/service` owns role checks, consent, encryption and validation; thin handlers sit inside the existing `/recipients/{recipientID}` chi group. Health card details are one AES-256-GCM encrypted JSON blob; vaccinations are plain rows. The web app adds a server-rendered tab with two subpages, and bottom sheets for editing.

**Tech Stack:** Go 1.25 (chi, sqlc 1.31.1, pgx, goose 3.30.1, testify), PostgreSQL, Next.js 16 App Router, next-intl, Tailwind v4, Radix-based `BottomSheet`.

**Spec:** `docs/PRD - CareLog MVP to Production.md` §6.12 (HRC-000, 001, 003), `docs/RFC - CareLog Technical Architecture.md` §21, mockups 1, 2, 6 and 7 in `docs/design/health-mockups/index.html` (approved 2026-12-17).

## Global Constraints

- No new dependency, Go or npm. Run sqlc and goose with `go run <module>@<version>`; this does not touch `go.mod`.
- Never hand-edit `internal/store/generated/`. Update `internal/store/schema.sql` together with every migration.
- Migrations are append-only and only add.
- Wrap Go errors with `fmt.Errorf("context: %w", err)`. Table-driven tests with `testify/require`.
- Logs, error strings and notifications never contain health content: IDs only.
- The UI says "Riwayat kesehatan" or "Kesehatan", never "Rekam medis". No vaccine due dates, reminders or completeness wording.
- Every string exists in `id.json` and `en.json`, under a new top-level `health` namespace.
- 360px first, 16px minimum text, 56px touch targets, Lucide icons, DESIGN.md tokens only.
- Access in step 1: owner reads and writes; assigned caregiver reads; viewer gets 403 and does not see the tab.
- Step 1 shows no placeholders for later features (medication, visits, charts, summary) and no vaccine photos.

## Pull Requests

Three PRs, each branched from the latest `development` after the previous one merges. Never stacked.

| PR | Branch | Tasks |
|---|---|---|
| 1 | `agent/health-privacy-fix` | 1, plus the docs and mockups already in this worktree |
| 2 | `agent/health-records-api` | 2–5 |
| 3 | `agent/health-records-web` | 6–9 |

**Before PR 2 deploys:** set `HEALTH_DATA_KEYS` on staging, then production, with a different key each, and store a copy outside the database backups. Without it the API refuses to start outside development, and `release.sh` rolls back.

**Before PR 1 deploys:** on staging and production run `SELECT count(*) FROM care_recipients WHERE medical_notes <> '';`. The web app never wrote this field, so 0 is expected. If it is not 0, nothing is lost (the column stays), but add the one-off encrypt command from RFC §21.3 to PR 2. If it is 0, skip that command.

## Local Test Setup

Docker is not required. Integration tests **skip silently** without a database, so check for `SKIP` in the output.

```bash
createdb carelog_health_test
export TEST_DATABASE_URL="postgres://$USER@localhost:5432/carelog_health_test?sslmode=disable"
go run github.com/pressly/goose/v3/cmd/goose@v3.30.1 -dir ./migrations postgres "$TEST_DATABASE_URL" up
```

## File Structure

| File | Responsibility |
|---|---|
| `migrations/20261217100000_health_records_step1.sql` | `health_consents`, `health_cards`, `vaccinations` |
| `internal/domain/health.go` | Enums, limits, consent version |
| `internal/healthcrypto/cipher.go` | Encrypt and decrypt with key IDs |
| `internal/service/health_access.go` | Role matrix and typed health errors |
| `internal/service/health_card.go` | Card type, validation, get, save, consent, overview |
| `internal/service/partial_date.go` | "2026", "2026-03", "2026-03-14" |
| `internal/service/vaccination.go` | Vaccine history |
| `internal/store/queries/health.sql` | All step 1 queries |
| `internal/http/health.go` | Routes, handlers, JSON shapes |
| `web/src/lib/health.ts` | Web types, API calls, formatting helpers |
| `web/src/app/[locale]/recipients/[id]/health-section.tsx` | Tab content |
| `web/src/app/[locale]/recipients/[id]/health/{card,vaccines}/page.tsx` | Subpages |
| `web/src/components/ui/{HealthCardView,HealthCardSheet,HealthConsent,VaccineList,VaccineSheet}.tsx` | View, edit sheets, consent step |
| `scripts/e2e-health-records.cjs` | End-to-end check |

## Review Focus

1. **A decrypt failure or wrong key** must show an error, never an empty card: an empty card reads as "no allergies". Tests in Tasks 3 and 4; screen in Task 7.
2. **A recipient ID from another workspace.** `RequireAssignmentAccess` lets owners through without checking it, so the service must return 404 on reads and writes. Test in Tasks 4 and 5.
3. **Saving the card twice from two devices.** The older screen must not silently erase a newly added allergy. Tests in Task 4 (409 `health_card_changed`).
4. **Vaccine dates around midnight and birth.** "Today" is the workspace's day, not UTC; month or year precision containing the birth date is valid. Tests in Task 5.
5. **Emergency numbers such as 112 or a clinic landline** must save; the caregiver-login phone validator would reject them. Test in Task 4.

---

### Task 1: Stop exposing `medical_notes`, and return 404 for a missing recipient

**Files:**
- Modify: `internal/http/recipients.go` (request and response structs, create, update, `toRecipientResponse`)
- Modify: `internal/service/recipient.go:24` (`ErrRecipientNotFound`), `:104`, `:249-300` (`CreateRecipientInput.MedicalNotes`)
- Test: `internal/http/recipients_privacy_test.go` (new), `internal/http/recipients_test.go:122` (comment)

**Interfaces:**
- Produces: `service.ErrRecipientNotFound` stays a package variable usable with `errors.Is`, but also implements `Code() "not_found"`, `Message() "Care recipient not found."`, `Status() 404`.

- [ ] **Step 1: Write the failing tests**

```go
func TestRecipientResponse_NeverContainsMedicalNotes(t *testing.T) {
	b, err := json.Marshal(toRecipientResponse(store.CareRecipient{
		MedicalNotes: pgtype.Text{String: "secret", Valid: true},
	}))
	require.NoError(t, err)
	require.NotContains(t, string(b), "medical_notes")
	require.NotContains(t, string(b), "secret")
}

func TestRecipientNotFound_Is404(t *testing.T) {
	w := httptest.NewRecorder()
	mapError(w, httptest.NewRequest(http.MethodGet, "/", nil),
		fmt.Errorf("get recipient: %w", service.ErrRecipientNotFound))
	require.Equal(t, http.StatusNotFound, w.Code)
}
```

- [ ] **Step 2: Run** `go test ./internal/http -run 'MedicalNotes|RecipientNotFound'`. Expected: both FAIL (the second with 500).
- [ ] **Step 3: Implement.** Remove `medical_notes` from both requests, the response and `CreateRecipientInput`. In the update handler pass `existing.MedicalNotes` straight into `UpdateCareRecipientParams`, so editing a profile never clears a stored value. Make `ErrRecipientNotFound` a value of a small comparable struct type.
- [ ] **Step 4: Run** `go test ./...` and `grep -rn "medical_notes" internal/http internal/service`. Expected: PASS; grep finds only the new test.
- [ ] **Step 5: Commit** `fix: stop returning medical_notes from the recipients API`, then commit the PRD, RFC, mockups and this plan separately as `docs: design health records`.

---

### Task 2: Schema, queries and domain constants

**Files:**
- Create: `migrations/20261217100000_health_records_step1.sql`, `internal/store/queries/health.sql`, `internal/domain/health.go`
- Modify: `internal/store/schema.sql`, `internal/tsgen/tsgen.go`, `web/src/lib/constants.generated.ts` (generated)
- Test: `internal/domain/health_test.go`

**Interfaces:**
- Produces, in `domain`: `AllergyStatus` (`unknown`, `none`, `listed`), `BloodType` (`A`, `B`, `AB`, `O`), `Rhesus` (`positive`, `negative`), `DatePrecision` (`day`, `month`, `year`), each with a plural slice and an `IsValid…` function like the existing enums; `const HealthConsentVersion = "2026-12"`; limits `MaxAllergies = 20`, `MaxConditions = 20`, `MaxEmergencyContacts = 3`, `MaxVaccinations = 200`, `HealthNameMax = 100`, `HealthReactionMax = 200`, `HealthOtherNotesMax = 1000`, `VaccineDoseLabelMax = 50`, `VaccineNoteMax = 500`.
- Produces, sqlc: `UpsertHealthConsent`, `HasHealthConsent`, `GetHealthCard`, `InsertHealthCard`, `UpdateHealthCard`, `ListVaccinations`, `CountVaccinations`, `CreateVaccination`, `UpdateVaccination`, `DeleteVaccination`.

- [ ] **Step 1: Write the migration** with the three "Step 1" tables and index exactly as in RFC §21.3, and a Down that drops them. Copy the same tables into `schema.sql`.
- [ ] **Step 2: Write the queries.** Every query filters on `workspace_id` **and** `recipient_id`.
  - `UpsertHealthConsent`: `ON CONFLICT (recipient_id, version) DO NOTHING`.
  - `InsertHealthCard :one`: `ON CONFLICT (recipient_id) DO NOTHING RETURNING updated_at`. No row means someone created it first.
  - `UpdateHealthCard :one`: adds `AND updated_at = @expected_updated_at`, sets `updated_at = clock_timestamp()`, `RETURNING updated_at`. No row means it changed.
  - `GetWorkspaceOwnerContact :one`: name and phone of the first active owner, for `HealthOverview.owner`.
  - `ListVaccinations`: `ORDER BY given_on DESC, created_at DESC`.
  - `UpdateVaccination :one` and `DeleteVaccination :execrows`: also filter on `id`.
- [ ] **Step 3: Write a failing test** that each `IsValid…` accepts its values and rejects `""` and `"x"`, then add `health.go` and register the four enums in `tsgen.Render`.
- [ ] **Step 4: Generate**

```bash
go run github.com/sqlc-dev/sqlc/cmd/sqlc@v1.31.1 generate
go run ./cmd/gen-constants -out ./web/src/lib/constants.generated.ts
```

Expected: `git diff internal/store/generated` shows only additions for health.
- [ ] **Step 5: Check the migration** with goose `up`, `down`, `up` on the test database, then `go test ./...`. Expected: PASS.
- [ ] **Step 6: Commit** `feat: add health records tables and queries`.

---

### Task 3: Encryption and key configuration

**Files:**
- Create: `internal/healthcrypto/cipher.go`, `internal/healthcrypto/cipher_test.go`
- Modify: `internal/config/config.go`, `internal/config/config_test.go`, `.env.example`, `deploy/env/api.env.example`, `docs/deploy.md`

**Interfaces:**
- Produces:

```go
func ParseKeys(raw string) ([]Key, error)      // "k2:base64,k1:base64"; first is active
func New(keys []Key) (*Cipher, error)
func (c *Cipher) Seal(plaintext []byte, aad string) ([]byte, error)
func (c *Cipher) Open(sealed []byte, aad string) ([]byte, error)
var ErrCannotDecrypt = errors.New("healthcrypto: cannot decrypt")
```

- Produces: `Config.HealthDataKeys string` from `HEALTH_DATA_KEYS`.

Stored format: 1 byte key ID length, key ID, 12-byte random nonce, GCM output. `Open` returns `ErrCannotDecrypt` for every failure, without detail.

- [ ] **Step 1: Write failing tests**
  - Round trip returns the same bytes, and sealing the same text twice gives different output.
  - `Open` gives `ErrCannotDecrypt` for: different AAD, one flipped byte, an unknown key ID, and empty, 1-byte and truncated input (no panic).
  - Data sealed with `k1` opens with keys `k2,k1`; new data from that cipher starts with key ID `k2`.
  - `ParseKeys` rejects: empty string, missing `:`, bad base64, a key that is not 32 bytes, duplicate IDs, an ID that is empty or over 32 characters. Its errors never contain the key text.
  - Config: missing keys fail in `staging` and `production` and pass in `development`; malformed keys fail everywhere.
- [ ] **Step 2: Run** `go test ./internal/healthcrypto ./internal/config`. Expected: FAIL.
- [ ] **Step 3: Implement** with `crypto/aes`, `cipher.NewGCM` and `crypto/rand`.
- [ ] **Step 4: Document.** Add a throwaway development key to `.env.example`, an empty entry to `api.env.example` (`printf 'k1:%s\n' "$(head -c 32 /dev/urandom | base64)"`), and to `docs/deploy.md`: set it before this release, keep a copy apart from database backups, rotate by putting the new key first and **keeping the old one**, and losing the key loses the data.
- [ ] **Step 5: Run the tests.** Expected: PASS. **Commit** `feat: add encryption for health details`.

---

### Task 4: Health card, consent and access rules

**Files:**
- Create: `internal/service/health_access.go`, `internal/service/health_card.go`, `internal/http/health.go`
- Modify: `internal/http/recipients.go` (add `Health *HealthHandlers`, mount inside the `/{recipientID}` group), `internal/http/router.go` (`Deps.HealthCipher *healthcrypto.Cipher`), `cmd/server/main.go`, `internal/http/routes_registered_test.go`
- Test: `internal/service/health_access_test.go`, `internal/service/health_card_test.go`, `internal/service/health_card_db_test.go`, `internal/http/health_test.go`

**Interfaces:**
- Consumes: `healthcrypto.Cipher`, Task 2 queries, `requireOwner`-style role from `middleware.GetWorkspaceRole`.
- Produces:

```go
type HealthSection string // HealthOverview, HealthCardSection, HealthVaccines
func CanAccessHealth(role domain.Role, section HealthSection, write bool) bool

type HealthService struct {
	Queries *store.Queries
	Cipher  *healthcrypto.Cipher // nil in development without a key
	Now     func() time.Time
}
type HealthActor struct {
	WorkspaceID, RecipientID, UserID uuid.UUID
	Role                             domain.Role
}

type HealthCard struct {
	AllergyStatus domain.AllergyStatus `json:"allergy_status"`
	Allergies     []Allergy            `json:"allergies"`  // name, reaction
	Conditions    []string             `json:"conditions"`
	BloodType     string               `json:"blood_type"` // "" = not filled in
	Rhesus        string               `json:"rhesus"`
	Doctor        DoctorContact        `json:"doctor"`     // name, place, phone
	Contacts      []EmergencyContact   `json:"contacts"`   // name, relation, phone
	Insurance     Insurance            `json:"insurance"`  // bpjs_number, other_name, other_number
	OtherNotes    string               `json:"other_notes"`
}
type StoredHealthCard struct { HealthCard; UpdatedAt time.Time }

func (s *HealthService) AcceptConsent(ctx context.Context, a HealthActor) error
func (s *HealthService) Card(ctx context.Context, a HealthActor) (*StoredHealthCard, error) // nil = none yet
func (s *HealthService) SaveCard(ctx context.Context, a HealthActor, card HealthCard, expected *time.Time) (*StoredHealthCard, error)
func (s *HealthService) Overview(ctx context.Context, a HealthActor) (HealthOverview, error)
```

`HealthOverview` JSON: `consent_required`, `card_updated_at` (null if none), `allergy_status`, `allergies`, `vaccination_count`, and `owner` (`name`, `phone`; caregivers only, null when the owner has no phone).

Typed errors (code, status): `ErrHealthForbidden` (`forbidden`, 403), `ErrHealthConsentRequired` (`health_consent_required`, 409), `ErrHealthCardChanged` (`health_card_changed`, 409), `ErrHealthCardUnreadable` (`health_card_unreadable`, 500), `ErrHealthUnavailable` (`health_unavailable`, 503, nil cipher).

Every service method checks in this order: role, cipher (503; card and overview only, vaccinations do not need it), recipient in workspace (404), consent (writes only), input. Reads work for archived recipients; writes need an active one.

- [ ] **Step 1: Write failing unit tests**
  - `CanAccessHealth`: all combinations of owner, caregiver, viewer and `""` × three sections × read/write. Only owner writes; owner and caregiver read; everything else is false.
  - `ValidateHealthCard(card *HealthCard) []RecipientError` trims text, drops fully empty rows, then: `listed` needs at least one allergy; `none` and `unknown` need zero; limits from Task 2 are counted in characters, not bytes; contact needs name and phone; rhesus without blood type is refused; phones match `^\+?[0-9(][0-9 ().-]{1,19}$` and have at least 3 digits. Accept `112`, `(031) 123-4567`, `0812 0000 0001`; refuse `abc`, `((` and, for a contact, `""`.
- [ ] **Step 2: Write failing database tests** (reuse `pinTestDeps`, `makeTeam`)
  - `TestHealthCard_RequiresConsent`: save gives `ErrHealthConsentRequired`; after `AcceptConsent` (called twice, no error) it succeeds.
  - `TestHealthCard_StoredEncrypted`: after saving allergy `Penisilin`, raw `details_enc` does not contain `Penisilin`; `Card` returns it.
  - `TestHealthCard_WrongKeyIsAnError`: reading with another key gives `ErrHealthCardUnreadable`, for both `Card` and `Overview`.
  - `TestHealthCard_SwappedRowIsAnError`: copy `details_enc` from recipient A to B; reading B fails.
  - `TestHealthCard_ConflictingSave`: two saves with the same `expected`; the second gives `ErrHealthCardChanged` and the first value stays. Same for two first saves with `expected == nil`.
  - `TestHealthCard_SaveReturnsItsOwnVersion`: the `UpdatedAt` from a save equals the row's value and works as `expected` for the next save; after another save in between, it gives `ErrHealthCardChanged`.
  - `TestHealthOverview_OwnerContact`: a caregiver gets the owner's name and phone; an owner gets null; an owner without a phone gives null.
  - `TestHealthCard_OtherWorkspace`: an owner of workspace 1 gets `ErrRecipientNotFound` for a recipient of workspace 2 on read, save and consent.
  - `TestHealthCard_Archived`: reads work, save gives `ErrRecipientNotFound`.
- [ ] **Step 3: Run** `go test ./internal/service -run Health -v`. Expected: FAIL, with no SKIP.
- [ ] **Step 4: Implement the service.** AAD is `"health_cards:" + recipientID`. `SaveCard` returns the `updated_at` from its own `RETURNING`, never from a second read: a second read could pick up another device's newer timestamp, and the next save would then erase that device's change. `pgx.ErrNoRows` from either write is `ErrHealthCardChanged`. Keep microsecond precision so it can be compared on the next save. On a decrypt or JSON failure log `recipient_id` only and return `ErrHealthCardUnreadable`; do not wrap the JSON error, which can quote values.
- [ ] **Step 5: Add routes** in the existing group: `GET /health`, `POST /health/consent` (204), `GET /health/card` (`data: null` if none), `PUT /health/card`. The card response carries an opaque `version` string; the PUT body is the card plus `expected_version` (that string unchanged, or null for the first save). Not `updated_at`: a client that parses it as a date loses the microseconds and every later save would be a 409. All health responses set `Cache-Control: no-store`. Add all four to `wantRoutes`.
- [ ] **Step 6: Write handler tests** like `write_role_guards_test.go`, with nil `Queries`: caregiver and viewer are refused on PUT and consent, viewer on both GETs, all before any database call. Also check `no-store`, and that a nil cipher gives 503.
- [ ] **Step 7: Run** `go test ./... && go vet ./...`. Expected: PASS, including `TestRouter_AllRoutesRegistered`.
- [ ] **Step 8: Commit** `feat: add health card API with consent and encryption`.

---

### Task 5: Vaccine history API

**Files:**
- Create: `internal/service/partial_date.go`, `internal/service/vaccination.go`
- Modify: `internal/http/health.go`, `internal/http/routes_registered_test.go`
- Test: `internal/service/partial_date_test.go`, `internal/service/vaccination_db_test.go`, `internal/http/health_test.go`

**Interfaces:**
- Consumes: `HealthService`, `HealthActor`, `CanAccessHealth`, the errors from Task 4.
- Produces:

```go
type PartialDate struct { Start time.Time; Precision domain.DatePrecision }
func ParsePartialDate(s string) (PartialDate, error)
func (d PartialDate) String() string // "2026", "2026-03" or "2026-03-14"
func (d PartialDate) End() time.Time // last day of the period

type VaccinationInput struct{ VaccineName, GivenOn, DoseLabel, Place, Note string }
type Vaccination struct {
	ID uuid.UUID
	VaccinationInput
}
func (s *HealthService) Vaccinations(ctx context.Context, a HealthActor) ([]Vaccination, error)
func (s *HealthService) AddVaccination(ctx context.Context, a HealthActor, in VaccinationInput) (Vaccination, error)
func (s *HealthService) UpdateVaccination(ctx context.Context, a HealthActor, id uuid.UUID, in VaccinationInput) (Vaccination, error)
func (s *HealthService) DeleteVaccination(ctx context.Context, a HealthActor, id uuid.UUID) error
```

JSON: `id`, `vaccine_name`, `given_on` (partial date string), `dose_label`, `place`, `note`. Edits send the full record. Unknown ID: `ErrVaccinationNotFound` (`not_found`, 404).

- [ ] **Step 1: Write failing date tests.** Accept `2026`, `2026-03`, `2024-02-29`; refuse `""`, `2026-13`, `2025-02-29`, `26`, `2026-3`, `2026-03-14T00:00`. Check `String()` round trips, and `End()` of `2024-02` is 29 February.
- [ ] **Step 2: Write failing rule tests** for `validateGivenOn(d PartialDate, dob *time.Time, today time.Time) *RecipientError`
  - `Start` after `today` is refused; the current month and current year are accepted.
  - `End()` before the birth date is refused; a month or year containing the birth date is accepted; no birth date means no lower limit.
  - `today` is the workspace's day: at `2026-12-16T18:00Z` (01.00 on the 17th in Jakarta), `2026-12-17` is accepted and `2026-12-18` refused.
- [ ] **Step 3: Write failing database tests**
  - Consent required to add; a caregiver can list but not add, edit or delete; a viewer cannot list.
  - Order for `2024`, `2026-03`, `2025-02-02`, `2026-09-14`: newest first, precision kept.
  - Empty name refused; names outside the suggestions accepted; record 201 refused.
  - Edit and delete with a recipient from another workspace, or another recipient in the same workspace, give 404 and change nothing.
- [ ] **Step 4: Run** `go test ./internal/service -run 'PartialDate|GivenOn|Vaccination' -v`. Expected: FAIL, with no SKIP.
- [ ] **Step 5: Implement**, then add `GET` and `POST /health/vaccinations`, `PATCH` and `DELETE /health/vaccinations/{vaccinationID}` (204), and the four `wantRoutes` entries.
- [ ] **Step 6: Run** `go test ./... && go vet ./...`. Expected: PASS. **Commit** `feat: add vaccine history API`.

---

### Task 6: Web client and the Kesehatan tab

**Files:**
- Create: `docs/design/health-records.md`, `web/src/lib/health.ts`, `web/src/app/[locale]/recipients/[id]/health-section.tsx`
- Modify: `recipient-tabs.tsx` and `page.tsx` in `web/src/app/[locale]/recipients/[id]/`, `web/src/messages/{id,en}.json`, `docs/design/README.md`

**Interfaces:**
- Consumes: the Task 4 and 5 endpoints.
- Produces, in `health.ts`: types `HealthCard`, `StoredHealthCard`, `HealthOverview`, `Vaccination`, `VaccinationInput` (enums from `constants.generated`); `healthApi.{overview, acceptConsent, card, saveCard, vaccinations, addVaccination, updateVaccination, deleteVaccination}` with the `(workspaceId, recipientId, …, extraHeaders?)` order used by `recipientApi`; `formatPartialDate(value: string, locale: string): string`; `telHref(phone: string): string`. `saveCard` sends the card's `version` back as `expected_version` exactly as received; never rebuild it from `updated_at`.

- [ ] **Step 1: Write `docs/design/health-records.md`** for the approved step 1 screens, in the style of `recipient-page.md`: layout from mockups 1, 2, 6 and 7, plus the copy and states listed in Tasks 6–8. Mark row 12 in the design README "Approved 2026-12-17" and link it.
- [ ] **Step 2: Add `health.ts`.** `formatPartialDate` gives "14 Sep 2026", "Mar 2026" or "2024" and must not shift the day by timezone (format in UTC). `telHref` keeps digits and a leading `+`.
- [ ] **Step 3: Add the tab.** `RecipientTabs` gets `showHealth: boolean` and the label "Kesehatan" (en "Health"), `?tab=health`. Segments size to their text (`flex-auto`, `px-1`) so four fit at 360px. For a viewer the tab is hidden and `?tab=health` shows Linimasa.
- [ ] **Step 4: Add `HealthSection`**, fetching the overview only on this tab. Order: allergy banner, then two rows, "Kartu kesehatan" and "Riwayat vaksin" ("{n} catatan" / "Belum ada catatan"), linking to the subpages.

| `allergy_status` | Banner |
|---|---|
| `listed` | Error tone, `TriangleAlert`: "Alergi: {names}" and reactions |
| `none` | Neutral: "Tidak ada alergi yang diketahui" |
| `unknown` or no card | Warning tone: "Alergi belum diisi" |
| Load failed | `role="alert"`: "Data kesehatan belum bisa dimuat. Jangan anggap tidak ada alergi." + "Coba lagi" |

- [ ] **Step 5: Verify**

```bash
cd web && pnpm lint && pnpm build && cd .. && python3 scripts/check-locale-parity.py && python3 scripts/check-i18n-coverage.py
```

Expected: all pass.
- [ ] **Step 6: Commit** `feat: add Kesehatan tab to the recipient page`.

---

### Task 7: Health card screens

**Files:**
- Create: `web/src/app/[locale]/recipients/[id]/health/card/page.tsx`, `HealthCardView.tsx`, `HealthCardSheet.tsx`, `HealthConsent.tsx` in `web/src/components/ui/`
- Modify: `web/src/components/ui/IncidentSheet.tsx`, `web/src/messages/{id,en}.json`

**Interfaces:**
- Consumes: `healthApi`, `BottomSheet`, `telHref`.
- Produces: `<HealthCardView card updatedAt compact? />` (`compact` shows allergies, conditions, blood type and contacts only); `<HealthConsent onAccept busy error />`, the body of a sheet step, reused in Task 8.

- [ ] **Step 1: Build the page** from mockup 2: allergies, emergency contacts and doctor with "Telepon" links, conditions, blood type, insurance, other notes, "Diperbarui {date}". Empty fields read "Belum diisi". When there is no emergency contact, a caregiver also sees "Telepon pengelola ({name})" if `overview.owner` is set, in the full and the compact view. Insurance numbers show the last 4 digits until "Tampilkan" is tapped (fully hidden if 4 digits or fewer). The owner has "Ubah kartu". The caregiver sees "Ada yang keliru? Beri tahu pengelola."
- [ ] **Step 2: Build the edit sheet.** Allergy choice comes first, as three chips: "Belum diisi", "Tidak ada yang diketahui", "Ada alergi". Add and remove rows for allergies, conditions and contacts. `preventDismiss` while there are changes. Errors sit at their field. On `health_card_changed` keep the typed input and show: "Kartu ini baru saja diubah dari perangkat lain. Muat ulang sebelum menyimpan."
- [ ] **Step 3: Add the consent step**, shown in the sheet before the form when `consent_required`:

> **Sebelum menyimpan data kesehatan**
> Data ini hanya untuk membantu perawatan {name}. Pengelola bisa mengubahnya, dan pengasuh yang ditugaskan bisa membacanya. Anda bisa mengubah atau menghapusnya kapan saja.
> ☐ Saya berhak mengisi data kesehatan {name} dan setuju CareLog menyimpannya.
> [Setuju dan lanjut]

- [ ] **Step 4: Add the card to the incident sheet.** When severity is High or Emergency, the details step shows "Lihat kartu kesehatan". It opens as a step **inside** the sheet (`compact` view), and "Kembali ke laporan" returns with everything typed still there. Load failure uses the Task 6 wording and never blocks sending the report.
- [ ] **Step 5: Verify** with the Task 6 commands, then take 360px screenshots, light and dark, and compare them with mockups 1 and 2.
- [ ] **Step 6: Commit** `feat: add health card screens`.

---

### Task 8: Vaccine history screens

**Files:**
- Create: `web/src/app/[locale]/recipients/[id]/health/vaccines/page.tsx`, `VaccineList.tsx`, `VaccineSheet.tsx` in `web/src/components/ui/`
- Modify: `web/src/messages/{id,en}.json`

**Interfaces:**
- Consumes: `healthApi`, `formatPartialDate`, `HealthConsent`.

- [ ] **Step 1: Build the list** from mockup 6. Row: name and dose label, date and place, note. The owner taps a row to edit and has "Tambah catatan vaksin"; the caregiver's rows are not buttons. Empty: "Belum ada catatan vaksin." and, for the owner, "Catat vaksin yang sudah diberikan, termasuk yang lama."
- [ ] **Step 2: Build the sheet** from mockup 7, without the photo button. Suggestion chips fill the name field: BCG, Polio, DPT, MR, PCV, Influenza, Hepatitis B, COVID-19. Date chips "Tanggal", "Bulan", "Tahun saja" switch between `<input type="date">`, month and year selects, and a year select; the years start at the birth year, or 100 years back without one. Do not use `<input type="month">`, which Firefox and desktop Safari do not support.
- [ ] **Step 3: Delete** from the edit sheet, with a confirm step: "Hapus catatan vaksin {name}?", "Batal" focused first, then "Hapus".
- [ ] **Step 4: Verify** with the Task 6 commands and 360px screenshots against mockups 6 and 7.
- [ ] **Step 5: Commit** `feat: add vaccine history screens`.

---

### Task 9: End-to-end check

**Files:**
- Create: `scripts/e2e-health-records.cjs` (same structure as `scripts/e2e-recipient-profil.cjs`)

- [ ] **Step 1: Write the script**
  1. Owner: opens Kesehatan, sees "Alergi belum diisi", accepts consent, saves allergy `Penisilin` and contact `112`, and sees both. Consent is not asked again when adding a vaccine.
  2. Owner: adds `MR` for a month only; the list shows "Mar 2026" style text. Edits it, then deletes it.
  3. Database: `details_enc` does not contain `Penisilin`.
  4. Caregiver: reads both pages, has no edit controls, opens the card from an Emergency incident, returns, and the typed description is still there.
  5. Viewer: no tab; direct API calls to card and vaccinations give 403.
  6. With an empty card, the caregiver sees the owner's phone link.
  7. A corrupted `details_enc` shows the load error, not "Belum diisi".
  8. 56px targets, no horizontal scroll at 360px, no page errors.
- [ ] **Step 2: Run** `node scripts/run-e2e.cjs health-records recipient incident touch-targets` against a local API and web app. Expected: every script passes.
- [ ] **Step 3: Final gate.** `go test ./...`, `go vet ./...`, `cd web && pnpm lint && pnpm build`. Run `golangci-lint run` if it is installed; otherwise say in the PR that it was not run.
- [ ] **Step 4: Commit** `test: cover health records end to end`.
