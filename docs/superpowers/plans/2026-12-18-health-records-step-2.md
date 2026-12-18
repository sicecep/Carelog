# Health Records Step 2 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make "today" the workspace's local day everywhere entries are logged. Then ship the medication schedule (HRC-002): the owner sets plans, caregivers record each dose in two taps, recorded doses land on the timeline once, and missed or refused doses reach the owner.

**Architecture:**
- Plans and doses are new tables, with logic in `internal/service/medication*.go`.
- Which doses are due is computed by a pure function from the plans and the workspace timezone. It is never stored ahead of time.
- Recording a dose writes a `medication` timeline entry and a `medication_doses` row in one transaction. A 15-minute asynq sweep stores `unrecorded` rows and notifies the owner.
- The web side adds a "Jadwal obat" page under the Kesehatan tab, today's doses in the tab and on the caregiver's Hari Ini, and a bottom sheet for recording.

**Tech Stack:** Go 1.25 (chi, sqlc 1.31.1, pgx, goose 3.30.1, asynq, testify), PostgreSQL, Next.js 16 App Router, next-intl, Tailwind v4, Radix `BottomSheet`.

**Spec:** `docs/PRD - CareLog MVP to Production.md`:
- §6.12, HRC-002 and the access table
- §21.3 "Health Records" edge cases
- §19.7 step 2
- the `medication_unrecorded` and `medication_not_given` notification rows

`docs/RFC - CareLog Technical Architecture.md`:
- §21.2 (the UTC-day finding)
- §21.3 (step 2 schema)
- §21.5 (routes)
- §21.7 (medication logic)

Mockups 1, 3, 4 and 5 in `docs/design/health-mockups/index.html` (approved 2026-12-17).

## Global Constraints

- No new dependency, Go or npm. UUIDv5 uses `uuid.NewSHA1` from `github.com/google/uuid`, which is already in `go.mod`.
- Never hand-edit `internal/store/generated/`. Update `internal/store/schema.sql` with every migration. Migrations are append-only and only add.
- Wrap Go errors with `fmt.Errorf("context: %w", err)`. Use table-driven tests with `testify/require`.
- Logs and error strings carry IDs only, never medicine names, doses or notes.
- Access:
  - Owner: view, edit, record.
  - Assigned caregiver: view and record (also passes `RequireAssignmentAccess`).
  - Viewer: 403 on every medication route. Recorded doses still appear on the timeline.
- The schedule is a checklist, not an alarm. No dose checks, no interaction checks, no push.
- The UI never says "Terlewat". An unrecorded dose reads **"Belum dicatat"**. The status labels are **Diberikan**, **Ditolak** and **Dilewati**.
- Recording window: from **2 hours before** to **12 hours after** `due_at`. "Belum dicatat" starts **60 minutes** after `due_at`. The sweep runs every **15 minutes** and looks back **24 hours**.
- Plan limits:
  - name 1–100 characters
  - dose 1–60
  - note ≤ 300
  - times 1–6, unique, `HH:MM`
  - weekdays 1–7, ISO, Monday = 1
  - dose note ≤ 200
  - at most **30** active plans per recipient (default chosen here; the spec sets none)
- Every string exists in `id.json` and `en.json`, under the existing `health` namespace.
- 360px first, 16px minimum text, 56px touch targets, Lucide icons, DESIGN.md tokens only.
- Screens without an approved mockup are mocked up and approved before their UI code (Task 7).

## Decisions This Plan Makes

| Question | Decision | Why |
|---|---|---|
| End date | New column `ends_on DATE`, separate from `effective_until` | Archiving closes a plan with `effective_until`. Without a separate column, restoring would lose the owner's end date. This deviates from RFC §21.3; Task 2 updates the RFC |
| A plan starting today | `effective_from = max(start of start_on in the workspace timezone, now)` | Creating a plan at 10.00 must not turn today's 07.00 dose into "Belum dicatat" |
| `start_on` in the past | Refused (`start_on` ≥ the workspace's today) | Past doses would appear as unrecorded |
| Dose note | Stored as the entry's `value_text` | The timeline already shows `value_text` under the title |
| Refused and skipped in summaries | `GetSummaryForRecipientAndDate` leaves out medication entries whose `value_json->>'status'` is `refused` or `skipped` | One query feeds both the WhatsApp summary and the digest email, so a refused dose can never count as given |
| Which owners are notified | Every owner of the workspace, one row each | Same as `NotifyOverdueTasks` |
| Notification subject | `uuid.NewSHA1(doseNamespace, plan_id ‖ due_at RFC3339)`, the same ID for both types | `idx_notifications_once_per_subject` keeps it to one alert of each type, even after undo and re-recording |

**Open for the user (default applied):** HRC-000 (5) says notification text never carries health content. The PRD notification table writes "Ada obat {nama} yang belum dicatat". These are in-app notifications, seen only by owners, so the plan follows the table and shows the medicine name. If not, the payload drops `name` and the text becomes "Ada obat yang belum dicatat (jadwal {jam})."

## Pull Requests

Each PR branches from the latest `development` after the previous one merges. PRs are never stacked.

| PR | Branch | Tasks |
|---|---|---|
| 1 | `agent/local-day-entries` | 1 |
| 2 | `agent/medication-api` | 2–6 |
| 3 | `agent/medication-web` | 7–10 (Task 7's mockups can be approved while PR 1 and PR 2 are in review) |

**Before PR 1 deploys:**
- Existing reports keep their UTC `report_date`. On release day in Jakarta, entries logged between 00.00 and 07.00 local time before the deploy are under yesterday's date.
- No backfill: the shift is at most 7 hours, on one day. Say so in the PR.

## Local Test Setup

This is the same as step 1. Integration tests **skip silently** without `TEST_DATABASE_URL`, so check the output for `SKIP`.

```bash
export TEST_DATABASE_URL="postgres://$USER@localhost:5432/carelog_health_test?sslmode=disable"
go run github.com/pressly/goose/v3/cmd/goose@v3.30.1 -dir ./migrations postgres "$TEST_DATABASE_URL" up
```

## File Structure

| File | Responsibility |
|---|---|
| `internal/service/local_day.go` | `LocalDay`, `entryDayCheck`, `reportDateFor` (Task 1) |
| `migrations/20261219100000_health_records_step2.sql` | `medication_plans`, `medication_doses` |
| `internal/domain/health.go` | Medication enums, limits, window constants |
| `internal/store/queries/medication.sql` | All step 2 queries |
| `internal/service/medication_schedule.go` | Pure due-dose calculation |
| `internal/service/medication_plan.go` | Plan validation, create, edit, stop, list, archive hooks |
| `internal/service/medication_dose.go` | Today's doses, recording |
| `internal/service/medication_sweep.go` | Unrecorded sweep and notifications |
| `internal/jobs/medication.go` | asynq task, like `overdue.go` |
| `internal/http/health_medication.go` | Routes and JSON shapes |
| `web/src/lib/medication.ts` | Types, API calls, formatting |
| `web/src/app/[locale]/recipients/[id]/health/medications/page.tsx` | Jadwal obat page |
| `web/src/components/ui/{MedicationPlanSheet,MedicationPlanList,DoseList,DoseSheet}.tsx` | Plan form, plan list, dose checklist, record sheet |
| `scripts/e2e-medication.cjs` | End-to-end check |

## Review Focus

1. **A dose near midnight, in a timezone other than Jakarta.**
   - A 23.30 dose recorded at 00.10 belongs to the 23.30 dose, and its entry belongs to the new day's report.
   - In `Asia/Jayapura` (UTC+9), a 07.00 dose is due at 22.00 UTC the day before.
   - Tests are in Tasks 1, 3 and 5.
2. **Two people record the same dose at once.** Exactly one entry and one dose row remain. The second person gets 409 with the first person's name and time. Test in Task 5.
3. **Editing a plan after a dose was given early.** A 20.00 dose recorded at 18.30, followed by an edit at 19.00, must not offer the 20.00 dose again. Test in Task 4.
4. **Archive and restore.**
   - No "Belum dicatat" and no notification for the archived period.
   - Restoring keeps the owner's end date.
   - Tests are in Tasks 4 and 6.
5. **A refused dose counting as given.**
   - The WhatsApp summary and the digest leave out refused and skipped doses.
   - The Hari Ini "Sudah dicatat" banner ignores them.
   - Tests are in Tasks 5 and 9.

---

### Task 1: Local day for entries (PR 1)

**Files:**
- Create: `internal/service/local_day.go`, `internal/service/local_day_test.go`
- Modify:
  - `internal/service/report.go`: `validateAddEntryInput`, `GetOrCreateTodayReport`, `AddEntry`, and `SubmitDaySummary`'s `time.LoadLocation`
  - `internal/service/entry_edit.go`: `checkEntryChange`, `UpdateEntry`, `DeleteEntry`
  - `internal/http/reports.go`: default timeline date
- Test: `internal/service/report_test.go`, `internal/service/entry_edit_test.go`, plus one database test in `report_summary_db_test.go`

**Interfaces:**
- Produces:

```go
// LocalDay is the calendar day of t in loc, "YYYY-MM-DD".
func LocalDay(t time.Time, loc *time.Location) string
// GetOrCreateTodayReport gains the location; every caller passes workspaceLocation(ws.Timezone).
func GetOrCreateTodayReport(ctx, queries, workspaceID, recipientID, contributorID, contributorRole, reportType, loc *time.Location) (store.DailyReport, error)
func checkEntryChange(row store.GetReportEntryForEditRow, callerID uuid.UUID, now time.Time, loc *time.Location, editing bool) error
```

`validateAddEntryInput(input, now time.Time, loc *time.Location)` replaces the `time.Now().Truncate(24*time.Hour)` check with `LocalDay(occurredAt, loc) == LocalDay(now, loc)`. Every location comes from `workspaceLocation` (the Jakarta fallback). `SubmitDaySummary` switches to it as well, so a bad timezone no longer gives two different days.

- [ ] **Step 1: Write failing tests**
  - `TestLocalDay`:
    - `2026-12-17T23:30Z` in Jakarta is `2026-12-18`.
    - `2026-12-17T16:59Z` is `2026-12-17`.
    - `2026-12-17T15:00Z` in `Asia/Jayapura` is `2026-12-18`.
  - `TestValidateAddEntryInput_LocalDay`: with `now` = 08.00 Jakarta (`01:00Z`):
    - `occurred_at` 06.30 Jakarta (`23:30Z` the day before) is accepted.
    - 23.59 Jakarta the day before is refused.
    - Any future time is refused.
  - `TestCheckEntryChange_LocalDay`: a report dated `2026-12-18` can be changed at `2026-12-18T00:05Z` (07.05 Jakarta) and not at `2026-12-18T17:05Z` (00.05 on the 19th).
  - `TestAddEntry_UsesWorkspaceDay` (database): at real `now`, the report row's `report_date` equals `LocalDay(now, Jakarta)`.
- [ ] **Step 2: Run** `go test ./internal/service -run 'LocalDay|AddEntry|CheckEntryChange' -v`. Expected: FAIL, no SKIP.
- [ ] **Step 3: Implement** `LocalDay` and the signature changes.
  - `AddEntry` already loads the recipient; it also loads the workspace with `queries.GetWorkspace`.
  - The timeline handler's default date becomes `LocalDay(time.Now(), workspaceLocation(ws.Timezone))`.
  - Remove the "UTC day" comments.
- [ ] **Step 4: Run** `go test ./... && go vet ./...`. Then run `node scripts/e2e-logging-sheet.cjs` and `node scripts/e2e-recipient-linimasa.cjs` against a local stack. Expected: all PASS.
- [ ] **Step 5: Commit** `fix: use the workspace day for logging and editing entries`. Open PR 1 with the release-day note above.

---

### Task 2: Schema, queries and domain constants

**Files:**
- Create: `migrations/20261219100000_health_records_step2.sql`, `internal/store/queries/medication.sql`
- Modify:
  - `internal/store/schema.sql`
  - `internal/domain/health.go`
  - `internal/domain/constants.go`: `NotificationMedicationUnrecorded = "medication_unrecorded"`, `NotificationMedicationNotGiven = "medication_not_given"`
  - `internal/store/queries/report_entries.sql`: `GetReportEntryForEdit` gains `EXISTS(SELECT 1 FROM medication_doses d WHERE d.entry_id = e.id) AS is_dose`
  - `internal/store/queries/daily_summary.sql`: the refused/skipped filter in `GetSummaryForRecipientAndDate`
  - RFC §21.3: add `ends_on`; §21.5: note `GET /doses` returns `recordable`
- Regenerate: `go run github.com/sqlc-dev/sqlc/cmd/sqlc@v1.31.1 generate`, then `go run ./cmd/gen-constants -out ./web/src/lib/constants.generated.ts` so the web app picks up the new enums.

**Interfaces:**
- Produces:
  - Tables exactly as in RFC §21.3 step 2, plus `ends_on DATE` (nullable, the owner's last day, inclusive). Its order against the start is checked in Go (Task 4), because `effective_from` is a timestamp and the start day is local.
  - Domain:
    - `MedicationStatus` (`given`, `refused`, `skipped`, `unrecorded`)
    - `MealInstruction` (`before_meal`, `with_meal`, `after_meal`)
    - `DoseEarly = 2*time.Hour`, `DoseLate = 12*time.Hour`, `DoseUnrecordedAfter = 60*time.Minute`, `DoseSweepLookback = 24*time.Hour`
    - `MaxActiveMedicationPlans = 30`
  - Queries (names used by later tasks):
    - `CreateMedicationPlan`
    - `GetMedicationPlanForUpdate` (`FOR UPDATE`, scoped to workspace and recipient)
    - `CloseMedicationPlan` (sets `effective_until`; guard `WHERE effective_until IS NULL`)
    - `ListMedicationPlans` (all of a recipient's plans that have not been replaced, newest first)
    - `ListMedicationPlansOverlapping(recipient_id, from, to)`
    - `CountActiveMedicationPlans`
    - `LastRecordedDueAt(plan_id)`
    - `PauseMedicationPlansForArchive(recipient_id, now)`
    - `ListPausedMedicationPlans(recipient_id)` (paused and not replaced)
    - `ListMedicationDoses(recipient_id, from, to)` joined to `users.name` for the recorder
    - `RecordMedicationDose` (the RFC §21.7 upsert)
    - `InsertUnrecordedDose` (`ON CONFLICT DO NOTHING RETURNING id`)
    - `ListSweepMedicationPlans(from, to)`: open plans of active recipients, with the workspace ID and timezone and the recipient name

- [ ] **Step 1:** Write the migration (Up and Down), update `schema.sql`, write the queries, regenerate.
- [ ] **Step 2: Write failing database tests** in `internal/service/medication_schema_db_test.go`:
  - `times` with 7 elements is refused by the database.
  - `weekdays '{0}'` is refused.
  - `UNIQUE (plan_id, due_at)` holds.
  - The status/entry CHECK refuses `given` without `entry_id`.
  - Deleting the entry deletes its dose.
- [ ] **Step 3: Run** `goose up`, `goose down` one step, `goose up`, then `go test ./internal/service -run MedicationSchema -v`. Expected: PASS, no SKIP. Also `go build ./... && go test ./...` (the `GetReportEntryForEdit` row type changed).
- [ ] **Step 4: Commit** `feat: add medication schedule schema`.

---

### Task 3: Due-dose calculation

**Files:** Create `internal/service/medication_schedule.go`, `internal/service/medication_schedule_test.go`

**Interfaces:**
- Produces:

```go
type PlanWindow struct {
	PlanID         uuid.UUID
	Times          []string   // "HH:MM", sorted
	Weekdays       []int      // ISO
	EffectiveFrom  time.Time
	EffectiveUntil *time.Time // exclusive
	EndsOn         *civilDate // inclusive, local
}
type DueDose struct { PlanID uuid.UUID; DueAt time.Time }
// DueDoses lists doses with from <= DueAt < to, sorted by DueAt then PlanID.
func DueDoses(plans []PlanWindow, from, to time.Time, loc *time.Location) []DueDose
func IsDueDose(p PlanWindow, dueAt time.Time, loc *time.Location) bool
func LocalDayBounds(day string, loc *time.Location) (start, end time.Time, err error)
```

`civilDate` is a `struct{Y int; M time.Month; D int}` in the same file. Walk each local day from `from` to `to`, combine each time with that day using `time.Date(..., loc)`, and keep a dose when the weekday matches, `EffectiveFrom <= due`, `due < EffectiveUntil`, and the day is on or before `EndsOn`.

- [ ] **Step 1: Write failing table tests** `TestDueDoses`:
  - every day, 07.00 and 19.00, over one Jakarta day → 2 doses at `00:00Z` and `12:00Z`
  - weekdays `{1,3,5}` over the week of Monday 2026-12-14 → 3 days
  - `EffectiveFrom` at 10.00 local → only 19.00 today
  - a plan closed at 12.00 and its replacement from 12.00 with 13.00 and 19.00 → 07.00 from the old plan, 13.00 and 19.00 from the new, and no 19.00 from the old
  - `EndsOn` today → today's doses only
  - `Asia/Jayapura` 07.00 → `22:00Z` the day before
  - `from` equal to a dose time is included; `to` equal to one is excluded
- [ ] **Step 2:** `TestIsDueDose`: true for a real dose; false for one minute off, the wrong weekday, or outside the window.
- [ ] **Step 3: Run** `go test ./internal/service -run 'DueDoses|IsDueDose' -v`. Expected: FAIL.
- [ ] **Step 4: Implement**, run again: PASS. **Commit** `feat: calculate due medication doses`.

---

### Task 4: Medication plans API

**Files:**
- Create: `internal/service/medication_plan.go`, `internal/http/health_medication.go`
- Modify:
  - `internal/service/health_access.go`: add section `HealthMedication`. Owner reads and writes; caregiver reads and records; viewer gets nothing. Add `CanRecordDose(role)`.
  - `internal/service/health_card.go`: `HealthOverview` gains `medication` (`active_plans`, `doses_today`, `recorded_today`).
  - `internal/http/recipients.go`: the archive and restore handlers call the hooks below inside the same transaction.
  - `internal/http/routes_registered_test.go`
- Test: `internal/service/health_access_test.go`, `internal/service/medication_plan_test.go`, `internal/service/medication_plan_db_test.go`, `internal/http/health_medication_test.go`

**Interfaces:**
- Consumes: Task 2 queries, Task 3 `PlanWindow`, `HealthService`, `HealthActor`.
- Produces:

```go
type MedicationPlanInput struct {
	Name, DoseText, MealInstruction, Note string // MealInstruction "" = none
	Times    []string // "HH:MM"
	Weekdays []int    // empty = every day
	StartOn  string   // "YYYY-MM-DD", workspace day
	EndsOn   string   // "" = none
}
type MedicationPlan struct {
	ID uuid.UUID
	MedicationPlanInput
	Status string // "active", "scheduled" (starts later), "ended", "stopped"
}
func (s *HealthService) MedicationPlans(ctx, a HealthActor) ([]MedicationPlan, error)
func (s *HealthService) AddMedicationPlan(ctx, a HealthActor, in MedicationPlanInput) (MedicationPlan, error)
func (s *HealthService) UpdateMedicationPlan(ctx, a HealthActor, id uuid.UUID, in MedicationPlanInput) (MedicationPlan, error) // returns the replacement
func (s *HealthService) StopMedicationPlan(ctx, a HealthActor, id uuid.UUID) error
func PauseMedicationPlansForArchive(ctx context.Context, q store.Querier, recipientID uuid.UUID, now time.Time) error
func ResumeMedicationPlansAfterRestore(ctx context.Context, q store.Querier, recipientID uuid.UUID, now time.Time, loc *time.Location) error
```

- `HealthService` gains `Pool *pgxpool.Pool`; the edit, stop and record transactions need it.
- Errors:
  - `ErrMedicationPlanNotFound` (`not_found`, 404)
  - `ErrMedicationPlanClosed` (`medication_plan_closed`, 409, for an edit or stop of a stopped or replaced plan)
  - `ErrMedicationPlanLimit` (`validation_error`, field `medications`)
- The closing moment for edit and stop is `max(now, LastRecordedDueAt + 1µs)`.
- On edit, the replacement gets `replaces_id`. Its `effective_from` is that same moment, or the new `StartOn`'s start if that is later.
- Routes:
  - `GET /health/medications`
  - `POST /health/medications` (201)
  - `PUT /health/medications/{planID}`
  - `POST /health/medications/{planID}/stop` (204)
- JSON keys: `id`, `name`, `dose_text`, `meal_instruction`, `note`, `times`, `weekdays`, `start_on`, `ends_on`, `status`.
- Consent is required for POST and PUT (step 1 rule). Writes need an active recipient. Check order as in step 1: role, then recipient in workspace (404), then consent, then input.

- [ ] **Step 1: Write failing unit tests**
  - `CanAccessHealth` and `CanRecordDose` for the full role × action matrix: viewer and `""` get false everywhere.
  - `validateMedicationPlan(in *MedicationPlanInput, today string) []RecipientError` trims and enforces every limit in Global Constraints. It also requires:
    - `times` that parse as `HH:MM`, which it de-duplicates and sorts
    - `weekdays` within 1–7, unique
    - `start_on` on or after `today`
    - `ends_on` on or after `start_on`
    - a known meal instruction
  - Accept the name `Obat tensi` and times `["19:00","07:00"]`, saved sorted. Refuse `24:00`, `7:00` and 7 times.
- [ ] **Step 2: Write failing database tests**
  - A caregiver lists but cannot add, edit or stop. A viewer cannot list.
  - Adding needs consent.
  - Plan 31 is refused.
  - Another workspace's plan ID gives 404 on edit and stop.
  - `TestUpdatePlan_AfterEarlyDose`:
    - Plan with 20.00. Record the 20.00 dose at 18.30 (use Task 5's service or insert directly), then edit at 19.00.
    - `DueDoses` over today returns exactly one 20.00 dose, and it is the recorded one.
  - `TestUpdatePlan_RacesRecording`: run the edit and a recording in two goroutines. Either the dose belongs to the old plan and the replacement starts after it, or the dose was refused because the plan closed. Never both.
  - Editing a stopped plan gives `ErrMedicationPlanClosed`.
  - `TestArchiveRestore`:
    - Archiving closes open plans with `paused_by_archive`.
    - Restoring creates replacements starting at restore time, with `ends_on` kept.
    - A plan whose `ends_on` passed during the archive gets no replacement.
- [ ] **Step 3: Run** `go test ./internal/service -run 'Medication|HealthAccess' -v`. Expected: FAIL, no SKIP.
- [ ] **Step 4: Implement** the service, the routes, the archive and restore hooks, and the overview fields.
- [ ] **Step 5: Write handler tests** like step 1's `health_test.go`. With nil `Queries`:
  - A caregiver is refused on POST, PUT and stop.
  - A viewer is refused on GET.
  - Both happen before any database call.
  - Responses send `Cache-Control: no-store`.

  Add the four routes to `wantRoutes`.
- [ ] **Step 6: Run** `go test ./... && go vet ./...`. Expected: PASS. **Commit** `feat: add medication plans API`.

---

### Task 5: Today's doses and recording

**Files:**
- Create: `internal/service/medication_dose.go`
- Modify:
  - `internal/http/health_medication.go`
  - `internal/service/entry_edit.go`: `UpdateEntry` returns `ErrEntryLocked{"A medication dose can be undone, not edited."}` when `row.IsDose`
- Test: `internal/service/medication_dose_test.go`, `internal/service/medication_dose_db_test.go`, `internal/service/report_summary_db_test.go`

**Interfaces:**
- Consumes: Task 3 `DueDoses`, `IsDueDose`, `LocalDayBounds`; Task 4 plan queries and `CanRecordDose`; `GetOrCreateTodayReport` from Task 1.
- Produces:

```go
type DoseView struct {
	PlanID          uuid.UUID
	Name, DoseText  string
	MealInstruction string
	DueAt           time.Time
	Status          string     // "open", "given", "refused", "skipped", "unrecorded"
	Overdue         bool       // open and now > DueAt+60m (shown as "Belum dicatat")
	Recordable      bool       // now within [DueAt-2h, DueAt+12h] and not recorded
	EntryID         *uuid.UUID
	RecordedBy      *DoseRecorder // id, name
	RecordedAt      *time.Time
	Note            string
}
type RecordDoseInput struct { PlanID uuid.UUID; DueAt time.Time; Status, Note string }
func (s *HealthService) Doses(ctx, a HealthActor, day string) ([]DoseView, error) // day "" = workspace today
func (s *HealthService) RecordDose(ctx, a HealthActor, in RecordDoseInput) (DoseView, error)
```

- `ErrDoseAlreadyRecorded` (`dose_already_recorded`, 409) carries `recorded_by_name` and `recorded_at` in the error details, for "Sudah dicatat {nama}, {jam}".
- `ErrDoseOutsideWindow` is `validation_error` with field `due_at`.
- Routes:
  - `GET /health/doses?date=YYYY-MM-DD` (default today; at most 7 days back, and today only for caregivers)
  - `POST /health/doses` (201)
- JSON is `snake_case` of `DoseView`, with `due_at` as RFC 3339 and `recorded_by` as `{id, name}`.
- No consent check on recording (RFC §21.5).

Recording follows RFC §21.7 in one transaction:
1. Lock the plan (`GetMedicationPlanForUpdate`) and check `IsDueDose` and the window.
2. `GetOrCreateTodayReport` with the workspace location.
3. Insert the entry:
   - category `medication`, subcategory `custom`
   - `occurred_at` = now
   - `value_text` = the note, or NULL
   - `value_json` = `{"plan_id","name","dose","due_at","status"}`
4. Upsert the dose. No row returned → read the existing dose, roll back, and return `ErrDoseAlreadyRecorded`.

- [ ] **Step 1: Write failing unit tests** for `doseState(due, now time.Time, recorded *store.MedicationDose) (status string, overdue, recordable bool)`:
  - due 13.00, now 10.59 → open, not recordable
  - now 11.00 → recordable
  - now 14.01 → overdue and recordable
  - now 01.00 next day (12 h) → recordable; at 01.01 → not recordable
  - with a `refused` row → status refused, not recordable
- [ ] **Step 2: Write failing database tests**
  - A caregiver records `given`. The timeline query for today returns one entry with `value_json.status = "given"`, and `Doses` shows it with the recorder's name.
  - `TestRecordDose_Concurrent`: two caregivers record at once. Result: one entry, one dose, and the loser gets `ErrDoseAlreadyRecorded` naming the winner.
  - Recording over an `unrecorded` row succeeds.
  - A `due_at` that is not a real dose (one minute off) is refused, as is a dose 12 h 1 min late.
  - The viewer gets 403. An unassigned caregiver gets 403.
  - Undo:
    - `DeleteEntry` by the author removes the dose, and `Doses` shows it open again.
    - `UpdateEntry` on it gives `ErrEntryLocked`.
  - The 23.30 dose recorded at 00.10 the next day lands in the new day's report, and `Doses(yesterday)` shows it as given.
  - `TestWhatsAppSummary_ExcludesNotGiven`: one given, one refused and one skipped dose give medication count 1.
- [ ] **Step 3: Run** `go test ./internal/service -run 'Dose|WhatsAppSummary' -v`. Expected: FAIL, no SKIP.
- [ ] **Step 4: Implement**, add the routes and `wantRoutes`, and write handler tests (viewer 403 before the database, malformed `due_at` gives 400).
- [ ] **Step 5: Run** `go test ./... && go vet ./...`. Expected: PASS. **Commit** `feat: record medication doses`.

---

### Task 6: Unrecorded sweep and owner notifications

**Files:**
- Create: `internal/service/medication_sweep.go`, `internal/jobs/medication.go`, `internal/jobs/medication_test.go`
- Modify:
  - `internal/jobs/runner.go`: register `TaskMedicationSweep = "health:medication-sweep"` with its own loop, interval `OverdueSweepInterval`
  - `cmd/server/main.go`
  - `internal/service/medication_dose.go`: notify on refused or skipped
- Test: `internal/service/medication_sweep_db_test.go`

**Interfaces:**
- Consumes: `ListSweepMedicationPlans`, `InsertUnrecordedDose`, `CreateNotification`, Task 3 `DueDoses`.
- Produces:

```go
func DoseSubjectID(planID uuid.UUID, dueAt time.Time) uuid.UUID // uuid.NewSHA1(doseNamespace, ...)
func SweepUnrecordedDoses(ctx context.Context, pool *pgxpool.Pool, now time.Time) (int, error)
type MedicationNotificationPayload struct {
	RecipientID, RecipientName, MedicineName, DueTime string // DueTime "HH:MM" local
}
```

- The sweep covers doses with `now-24h <= due_at < now-60m`.
- Each plan's `ListSweepMedicationPlans` row brings its own timezone. Recipients that are archived (`is_active = false`) are skipped.
- For each inserted `unrecorded` row, it notifies every owner in the same transaction.
- `RecordDose` with `refused` or `skipped` adds a `medication_not_given` notification to the recording transaction. `ErrNoRows` from the once-per-subject index is not an error.

- [ ] **Step 1: Write failing tests**
  - `DoseSubjectID` is stable and distinct per `(plan, due)`.
  - The asynq task ID buckets like `TestNewOverdueSweepTask_BucketsTaskID`.
- [ ] **Step 2: Write failing database tests**
  - A dose due 61 minutes ago becomes `unrecorded` with one notification per owner. A second run adds nothing.
  - A dose due 59 minutes ago, or 25 hours ago, is untouched.
  - Undo of a recorded dose followed by a sweep gives `unrecorded` and no second notification.
  - An archived recipient gets nothing.
  - Refused gives one `medication_not_given`. Undo and refusing again gives no second one.
  - The notification payload has no note text.
- [ ] **Step 3: Run** `go test ./internal/service ./internal/jobs -run 'Sweep|DoseSubject|Medication' -v`. Expected: FAIL. **Implement**, run again: PASS.
- [ ] **Step 4: Run** `go test ./... && go vet ./...`. **Commit** `feat: sweep unrecorded doses and notify owners`. Open PR 2.

---

### Task 7: Mockups for the screens not yet approved

**Files:** Modify `docs/design/health-mockups/index.html` (new figures 11–14) and regenerate `all-screens.png`.

New screens at 360px, in the style of mockups 3–5:
- **11 · Jadwal obat (Pengelola):** active plans with times, days and dose; "Ubah" and "Hentikan"; a "Sudah berhenti" section; "Tambah obat".
- **12 · Hentikan obat:** a confirm sheet saying "Riwayat tetap tersimpan".
- **13 · Sudah dicatat orang lain:** the record sheet after a 409, "Sudah dicatat Sari, 13.05", with no status buttons.
- **14 · Obat hari ini in the Kesehatan tab:** the dose list under the row from mockup 1, including "Belum dicatat", a dose of mine with "Batalkan", and a refused dose with its note.

- [ ] **Step 1:** Build the figures and take light and dark screenshots.
- [ ] **Step 2:** Show them to the user and wait for approval. Tasks 8–10 do not start before it. Record the approval date in `docs/design/README.md`.

---

### Task 8: Web client and the Jadwal obat page

**Files:**
- Create: `web/src/lib/medication.ts`, `web/src/app/[locale]/recipients/[id]/health/medications/page.tsx`, `web/src/components/ui/MedicationPlanList.tsx`, `web/src/components/ui/MedicationPlanSheet.tsx`
- Modify: `web/src/app/[locale]/recipients/[id]/health-section.tsx` (the "Jadwal obat" row with "{recorded} dari {total} dosis tercatat hari ini"), `web/src/lib/health.ts` (overview type), `web/src/messages/{id,en}.json`

**Interfaces:**
- Consumes: Task 4 and 5 JSON; `loadHealthPage` from step 1.
- Produces:
  - `medicationApi.{plans, addPlan, updatePlan, stopPlan, doses, recordDose}`
  - `type DoseView`
  - `formatDoseTime(iso, locale, timezone)` → "13.00" in id, "1:00 PM" in en

Page behaviour:
- The page is server-rendered, like `health/vaccines/page.tsx`.
- `MedicationPlanSheet` follows mockup 5:
  - time chips with "+ Jam", at most 6
  - "Setiap hari" / "Pilih hari"
  - meal chips "Sebelum", "Sesudah", "Bebas"; plus "Saat makan" for `with_meal`, which the mockup lacks; add it to figure 11 for approval
  - the end date
  - the footer line "Ini daftar cek, bukan alarm. Ikuti dosis dari dokter."
- The consent step and discard guard work as in `VaccineSheet`.
- A caregiver sees the list read-only, with no buttons.

- [ ] **Step 1:** Add messages; run the parity and coverage scripts.
- [ ] **Step 2:** Implement, then run `pnpm lint && pnpm build`. Expected: PASS. **Commit** `feat: add medication schedule screens`.

---

### Task 9: Dose checklist, recording, Hari Ini and timeline

**Files:**
- Create: `web/src/components/ui/DoseList.tsx`, `web/src/components/ui/DoseSheet.tsx`
- Modify:
  - `health-section.tsx`: today's `DoseList` under the row
  - `web/src/app/[locale]/dashboard/page.tsx` and `today-client.tsx`: the caregiver's "Obat hari ini · {name}" card for the selected recipient, showing the next recordable dose first, as in mockup 3
  - `web/src/app/[locale]/recipients/[id]/timeline-rail.tsx`: a medication entry with `value_json.plan_id` shows the medicine name as title and "{dose} · {status}" as detail
  - `web/src/lib/already-logged.ts`: ignore entries whose `value_json.status` is `refused` or `skipped`
  - `web/src/components/ui/NotificationBell.tsx`: render both new types and link to `?tab=health`
  - messages

Behaviour:
- **"Diberikan" in two taps:** tap the dose row, then tap "Diberikan" in the sheet, which saves right away. "Ditolak" and "Dilewati" also save on tap; the note field is above the buttons.
- **After a 409:** the sheet shows mockup 13.
- **Undo:** a dose recorded by me today shows "Batalkan", which calls the existing entry `DELETE` and refreshes.
- **Statuses:**
  - Not yet recordable: "Nanti {jam}".
  - Overdue: "Belum dicatat" with the warning tone. Never red, never "Terlewat".

- [ ] **Step 1:** Write a unit check for the timeline title helper and the `already-logged` change, in the repo's existing test style. If no web unit tests exist, cover them in Task 10.
- [ ] **Step 2:** Implement, then run `pnpm lint && pnpm build`, the coverage check and `node scripts/e2e-logging-sheet.cjs`. Expected: PASS. **Commit** `feat: record doses from Hari Ini and the Kesehatan tab`.

---

### Task 10: End-to-end check

**Files:** Create `scripts/e2e-medication.cjs`, with the same structure as `scripts/e2e-health-records.cjs`.

- [ ] **Step 1: Write the script.** Seed a plan whose doses fall around the current time, computed from `Date.now()` in Asia/Jakarta, so the run doesn't depend on the clock. Sections:
  1. The owner adds "Obat tensi", 1 tablet, at two times (one 30 minutes ago, one in 3 hours). The list shows it, and the tab row reads "0 dari 2".
  2. The caregiver's Hari Ini shows the card. Recording "Diberikan" takes 2 taps, and the row shows "Diberikan {jam} · Anda".
  3. The timeline shows the entry once. The WhatsApp summary API counts medication 1.
  4. A second caregiver opening the same dose sees "Sudah dicatat".
  5. Undo makes it open again. Recording "Ditolak" with a note shows it on the timeline. The owner has one `medication_not_given` notification.
  6. The owner edits the dose to "2 tablet". The recorded dose keeps "1 tablet".
  7. The owner stops the plan. It moves to "Sudah berhenti", and history stays.
  8. The viewer gets 403 on `medications` and `doses`, has no tab, and still sees the given dose on the timeline.
  9. 56px targets, 360px width, no page errors, light and dark screenshots when `E2E_SHOTS` is set.
- [ ] **Step 2: Run** it, plus `e2e-health-records`, `e2e-incident-sheet`, `e2e-recipient-linimasa`, `e2e-touch-targets` and `e2e-role-nav`, against a local stack. Expected: all PASS.
- [ ] **Step 3: Final gate:** `go test ./...` (with `TEST_DATABASE_URL`, no SKIP in the medication tests), `go vet ./...`, `cd web && pnpm lint && pnpm build`, the i18n parity and coverage checks. **Commit** `test: cover medication schedule end to end`. Update PRD §6.12's status line and `docs/design/README.md`. Open PR 3.
