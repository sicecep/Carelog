# Health Records Step 4 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship growth and vitals charts (HRC-005) for every role that can see the recipient, with owner-added past weight and height, and the A4 health summary for the doctor (HRC-006) for owners on Starter and Pro.

**Architecture:**
- **Measurements.** A new `body_measurements` table (RFC §21.3, step 4) holds owner-added weight and height with a date. The profile's `weight_kg` / `height_cm` stay the latest known value and are kept in step both ways.
- **Charts.** One read path in `internal/service/health_charts.go`:
  - weight merges `body_measurements` with `report_entries` (health / weight)
  - height comes from `body_measurements` only
  - blood pressure, temperature and SpO2 come from `report_entries`

  Entry points follow the plan's history limit; measurements never do. The web draws the line as a Server Component SVG; a small client part handles tapping a point. A readable list of the same values sits under every chart.
- **Summary.** `GET /summary` returns everything the A4 page needs in one response (owner only, gated by `plan_configs.health_summary`). The web renders it on a print-styled page; nothing is stored, and the user prints or saves it as PDF from the phone.

**Tech Stack:** Go 1.25 (chi, sqlc 1.31.1, pgx, goose 3.30.1, testify), PostgreSQL, Next.js 16 App Router, next-intl, Tailwind v4 (`print:` variant), Radix `BottomSheet`. No chart library (RFC §21.1).

**Spec:**
- `docs/PRD - CareLog MVP to Production.md`:
  - §6.12: HRC-005, HRC-006, the access table and the plans table
  - §19.7 step 4
- `docs/RFC - CareLog Technical Architecture.md` §21.1 (charts and summary choices), §21.3 (step 4 schema and "Existing columns"), §21.4, §21.5 (routes) and §21.8.
- Mockups 9, 10 and 11 in `docs/design/health-mockups/index.html` (approved 2026-12-17), plus the step 4 mockups from Task 6.

## Global Constraints

- **Dependencies and code rules**
  - No new dependency, Go or npm. Charts are hand-written SVG; the PDF is the browser's print.
  - Never hand-edit `internal/store/generated/`. Update `internal/store/schema.sql` with every migration. Migrations are append-only and only add.
  - Wrap Go errors with `fmt.Errorf("context: %w", err)`. Use table-driven tests with `testify/require`.
- **Logs and errors** carry IDs only, never values, names, diagnoses or visit text. Summary requests are not logged beyond the standard request line (method, path, status).
- **Access** (PRD §6.12 table, enforced in the service):

  | | Owner | Assigned caregiver | Viewer |
  |---|---|---|---|
  | Charts (`GET /charts`) | Yes | Yes | Yes |
  | Add or delete a measurement | Yes | 403 | 403 |
  | Summary | Yes (Starter, Pro) | 403 | 403 |

  Viewers still get 403 on the card, medication, vaccines and visits.
- **Charts**
  - Metrics, in this order: `weight`, `height`, `blood_pressure`, `temperature`, `spo2`. A metric appears only when it has data.
  - Ranges: `7`, `30`, `90` days, counted in workspace-local days including today (range 7 = today and the 6 days before). `all` exists for `weight` and `height` only.
  - No normal ranges, percentiles, colours that judge a value, or trend words.
  - Fewer than 2 points: show the value and a short hint instead of a line.
  - Blood pressure: systolic and diastolic differ by line style and label, not only colour.
  - Every chart has a list of the same values: value, date and time (or date only for measurements), and who logged it.
- **Plans**
  - Free: chart entry points from the last **7** days. Starter: **90**. Pro: all. These are `plan_configs.history_days`.
  - Measurements are **never** cut by the plan.
  - Summary: Starter and Pro (`plan_configs.health_summary`). Free answers 403 `upgrade_required`.
- **Measurements**
  - weight **0.5–300** kg, height **20–250** cm (the RFC §21.3 checks); at least one of the two
  - `measured_on`: not in the future (workspace today), not before the birth date when known
  - at most **1,000** measurements per recipient
  - writes need consent (409 `health_consent_required`) and an active recipient, as in step 1
- **Summary**
  - Periods: `30` days, `90` days, or custom `from`/`to`. `to` ≤ workspace today, `from` ≤ `to`, length ≤ **90** days on Starter and ≤ **366** on Pro.
  - Sections: `card` (allergies and conditions), `medication`, `visits`, `vaccines`, `charts`. Insurance numbers only when `insurance=1`.
  - Header: recipient name and age, the period, the creation date, and exactly **"Catatan keluarga, bukan rekam medis resmi."** / "Family notes, not an official medical record."
  - An included section with no data says so; it never disappears.
  - CareLog keeps no copy: no table, no file, no cache; `Cache-Control: no-store`.
- **Copy**
  - Every string exists in `id.json` and `en.json`, under the existing `health` namespace.
  - The UI says "Riwayat kesehatan", never "Rekam medis".
- **UI:** 360px first, 16px minimum text, 56px touch targets, Lucide icons, DESIGN.md tokens only (no `dark:` utilities, no raw palette classes). The printed page is light whatever the app theme is. Screens without an approved mockup are mocked up and approved before their UI code (Task 6).

## Decisions This Plan Makes

| Question | Decision | Why |
|---|---|---|
| Where viewers see charts | Viewers get the Kesehatan tab with only the "Grafik" row (and the charts page). Every other row and the consent step stay hidden for them | The PRD table gives viewers charts and nothing else in the tab; a separate entry point elsewhere would split health in two places |
| The tab's "Grafik" row | Fed by `GET /charts` (the metric index), for every role, not by the overview | The overview is 403 for viewers and carries card data they must not get |
| Ranges beyond the plan | Chips for ranges longer than the plan's `history_days` show a lock and the plan name; the API answers 403 `upgrade_required` for them. `all` for weight and height is open on every plan: it returns every measurement plus entry weights inside the plan window | Owner-added weight and height are "not cut by the plan's history limit" (PRD plans table) |
| Profile and measurements | Editing weight or height on the profile adds a measurement dated today. A new measurement updates the profile value only when no other measurement of that field is newer **and** one of these holds: an earlier measurement of that field exists, the profile value is empty, or it is dated today | RFC §21.3 "Existing columns". A profile value from before step 4 has no date, so a backdated 2019 weight must not replace it |
| Deleting the latest measurement | The profile value becomes the newest remaining measurement; if none remains, the profile value stays | The profile must never show a deleted value as "latest" when an older one exists |
| Who logged a point | Entries: the report's contributor (`daily_reports.contributor_id`). Measurements: `created_by`. A deleted user shows as "Tidak diketahui" | HRC-005 (4) |
| Vaccines in the summary | The full history, not only the period | Mockup 11 shows a 2025 vaccine in a 30-day summary; old vaccines are the point of the section |
| Medication in the summary | One row per medicine name and dose text, across plan versions active in the period: schedule times, counts of Diberikan, Ditolak + Dilewati, Belum dicatat by `due_at` in local days | Mockup 11 |
| Summary period cap | ≤ 90 days on Starter (its history window), ≤ 366 on Pro | Keeps Starter's summary inside data Starter can already see |
| Print theme | `@media print` forces the light tokens, A4 portrait, 15 mm margins, and hides the app nav and the form buttons | A dark-mode print wastes ink and may be unreadable |

## Pull Requests

Each PR branches from the latest `development` after the previous one merges. PRs are never stacked.

| PR | Branch | Tasks |
|---|---|---|
| 1 | `agent/health-charts-summary-api` | 1–5 |
| 2 | `agent/health-charts-summary-web` | 6–9 (Task 6's mockups can be approved while PR 1 is in review) |

## Local Test Setup

Same as steps 2 and 3. Integration tests **skip silently** without `TEST_DATABASE_URL`, so check the output for `SKIP`.

```bash
export TEST_DATABASE_URL="postgres://$USER@localhost:5432/carelog_health_test?sslmode=disable"
go run github.com/pressly/goose/v3/cmd/goose@v3.30.1 -dir ./migrations postgres "$TEST_DATABASE_URL" up
```

## File Structure

| File | Responsibility |
|---|---|
| `migrations/20261224100000_health_records_step4.sql` | `body_measurements`, `plan_configs.health_summary` |
| `internal/store/queries/health_charts.sql` | Measurement CRUD, chart point queries, summary queries |
| `internal/service/health_measurements.go` | Measurement validation, add, delete, profile sync |
| `internal/service/health_charts.go` | Metric index, chart points, plan window |
| `internal/service/health_summary.go` | Summary request validation and assembly |
| `internal/http/health_charts.go` | Chart, measurement and summary routes, JSON shapes |
| `web/src/lib/charts.ts`, `web/src/lib/summary.ts` | Types, API calls, chart geometry, formatting |
| `web/src/app/[locale]/recipients/[id]/health/charts/page.tsx` | Grafik page |
| `web/src/app/[locale]/recipients/[id]/health/summary/page.tsx`, `.../summary/print/page.tsx` | Summary form, A4 page |
| `web/src/components/ui/{HealthChart,ChartPoints,ChartList,MeasurementSheet,SummaryForm}.tsx` | SVG chart, tap a point, value list, add weight or height, summary form |
| `scripts/e2e-health-charts.cjs` | End-to-end check |

## Review Focus

1. **Workspace-local days.** A blood pressure logged at 06.30 Jakarta six days ago is inside range 7 and inside the Free window; one logged at 23.30 Jakarta seven days ago is outside both. The same holds for `Asia/Jayapura`. Tests in Task 3.
2. **Plan edges.**
   - On Free, `weight&range=all` returns a 2019 measurement and only the entry weights from the last 7 days; `range=30` answers 403 `upgrade_required`.
   - On Free, the summary answers 403 `upgrade_required`; on Starter a 120-day period answers 400.
   - A workspace that drops from Pro to Free sees its old entry points disappear from charts, while its measurements stay.
   - Tests in Tasks 3 and 4.
3. **An unreadable health card in the summary.** With a missing or wrong `HEALTH_DATA_KEYS`, the summary fails with the card error. It never prints "Belum diisi" or an allergy-free card. The same for visit details. Test in Task 4.
4. **Entries that change after logging.** An edited vital shows its new value; an undone vital disappears; a reading with a malformed `value_json` is skipped (logged with its entry ID), never a 500 for the whole chart. Tests in Task 3.
5. **Role and scope leaks.**
   - A viewer gets charts but 403 on measurements, the summary, the card, medication, vaccines and visits.
   - An unassigned caregiver gets 403 on charts.
   - A measurement ID from another recipient or workspace answers 404 on delete.
   - The summary for another workspace's recipient answers 404.
   - Tests in Task 5.

---

### Task 1: Schema (PR 1)

**Files:**
- Create: `migrations/20261224100000_health_records_step4.sql`, `internal/store/queries/health_charts.sql`, `internal/service/health_step4_schema_db_test.go`
- Modify: `internal/store/schema.sql`; `internal/domain/constants.go` (`PlanLimit`); `internal/domain/health.go`; regenerate `web/src/lib/constants.generated.ts`

**Interfaces:**
- Produces:
  - Tables: `body_measurements` and `plan_configs.health_summary`, exactly as RFC §21.3 "Step 4".
  - `domain.PlanLimit.HealthSummary bool` (json `healthSummary`): false for Free, true for Starter and Pro. The existing drift test that compares `PlanLimits` with `plan_configs` covers the new column.
  - `domain.MaxMeasurements = 1000`, `domain.MeasurementWeight` (0.5–300) and `domain.MeasurementHeight` (20–250) as the same range type as `domain.RecipientWeight`.
  - `domain.ChartMetric` (string) with `ChartMetricWeight`, `ChartMetricHeight`, `ChartMetricBloodPressure`, `ChartMetricTemperature`, `ChartMetricSpO2`, and `domain.ChartMetrics` in display order.
  - Queries (sqlc names):
    - `CreateBodyMeasurement` (returns the row), `GetBodyMeasurement(id, recipient_id, workspace_id)`, `DeleteBodyMeasurement`, `CountBodyMeasurements`
    - `LatestBodyMeasurement(recipient_id, field)`: newest `measured_on, created_at` with that field set; two queries, `LatestWeightMeasurement` and `LatestHeightMeasurement`
    - `ListMeasurementPoints(recipient_id, workspace_id, from_date NULLABLE)`: id, measured_on, weight_kg, height_cm, created_by, creator name (LEFT JOIN users)
    - `ListVitalEntryPoints(recipient_id, workspace_id, subcategory, since TIMESTAMPTZ)`: entry id, occurred_at, value_json, contributor id and name; `category = 'health'`, ordered `occurred_at`
    - `ListVitalSubcategoriesWithData(recipient_id, workspace_id, since)`: distinct subcategories among vitals since a time
    - `SetRecipientWeight(id, weight_kg)`, `SetRecipientHeight(id, height_cm)`
    - `SummaryDoseCounts(recipient_id, workspace_id, from TIMESTAMPTZ, to TIMESTAMPTZ)`: per `medication_plans.name, dose_text`: the union of `times` across versions, and counts per dose status
    - `ListHealthVisitsBetween(recipient_id, workspace_id, from_date, to_date)`

- [ ] **Step 1:** Write the migration (Up and Down), update `schema.sql`, write the queries, run `go run github.com/sqlc-dev/sqlc/cmd/sqlc@v1.31.1 generate`. Add the domain values and run `go run ./cmd/gen-constants -out ./web/src/lib/constants.generated.ts`.
- [ ] **Step 2: Write failing database tests** `TestHealthStep4Schema`:
  - a measurement with neither weight nor height is refused
  - weight 0.4 and height 251 are refused
  - deleting the recipient deletes its measurements
  - `plan_configs.health_summary` is false for `free` and true for `starter` and `pro`
- [ ] **Step 3: Run** `goose up`, `goose down` one step, `goose up`, then `go test ./internal/service -run HealthStep4Schema -v` and `go test ./internal/domain`. Expected: PASS, no SKIP. Then `go build ./... && go test ./...`.
- [ ] **Step 4: Commit** `feat: add body measurement schema and summary plan flag`.

---

### Task 2: Measurements and profile sync

**Files:**
- Create: `internal/service/health_measurements.go`, `internal/service/health_measurements_test.go`, `internal/service/health_measurements_db_test.go`
- Modify: `internal/service/health_access.go` (+ its test), `internal/service/recipient.go` (+ a DB test)

**Interfaces:**
- Consumes: Task 1 queries and domain values.
- Produces:
  - `HealthSectionCharts` and `HealthSectionSummary` in `health_access.go`. `CanAccessHealth`:
    - charts read: owner, caregiver, viewer; charts write: owner
    - summary read: owner only
  - `type MeasurementInput struct { MeasuredOn string; WeightKg *float64; HeightCm *float64 }` (json `measured_on`, `weight_kg`, `height_cm`)
  - `type Measurement struct { ID uuid.UUID; MeasuredOn string; WeightKg *float64; HeightCm *float64; CreatedBy *uuid.UUID; CreatedByName string }`
  - `func (s *HealthService) AddMeasurement(ctx, a HealthActor, in MeasurementInput) (Measurement, error)`
  - `func (s *HealthService) DeleteMeasurement(ctx, a HealthActor, id uuid.UUID) error`
  - Validation errors use field names `measured_on`, `weight_kg`, `height_cm`, and `measurements` for the limit.

- [ ] **Step 1: Write failing table tests** `TestCanAccessHealth_Step4`: every role × {charts read, charts write, summary read}, matching the Global Constraints table; unknown roles get false.
- [ ] **Step 2: Write failing table tests** `TestValidateMeasurementInput`:
  - empty, `{}` with neither value → error on `weight_kg`
  - `measured_on` tomorrow (workspace today) → `measured_on`
  - `measured_on` before the birth date → `measured_on`
  - weight 0.4 or 301, height 19.9 or 251 → their field
  - weight only, height only, both → valid
- [ ] **Step 3: Write failing database tests** `TestMeasurements`:
  - the owner adds a measurement; a caregiver and a viewer get `ErrForbidden`
  - no consent → `ErrHealthConsentRequired`; archived recipient → the step 1 archived error
  - profile sync, one case per row:
    - profile weight 70, no measurements, add 2019-06-01 62 → profile stays 70
    - profile weight 70, no measurements, add today 68 → profile 68
    - profile weight empty, add 2019-06-01 62 → profile 62
    - measurements 2026-12-01 65, add 2026-12-10 66 → profile 66; then add 2026-11-01 60 → profile stays 66
  - deleting the latest weight sets the profile to the next newest; deleting the only one leaves the profile value
  - the 1,001st measurement is refused on `measurements`
  - deleting an ID from another recipient → `ErrNotFound`
- [ ] **Step 4: Write a failing database test** `TestUpdateRecipient_AddsMeasurement`: changing weight on the profile adds one measurement dated workspace today with only the weight; changing nothing adds none; changing both adds one row with both.
- [ ] **Step 5: Implement.** Add and delete run in one transaction with the profile update, behind `prepareWrite` (consent and active recipient) as the vaccine writes do. The recipient update adds its measurement in the same transaction as the profile update and does not require consent.
- [ ] **Step 6: Run** `go test ./internal/service -run 'CanAccessHealth|Measurement|UpdateRecipient' -v`. Expected: PASS, no SKIP.
- [ ] **Step 7: Commit** `feat: add body measurements with profile sync`.

---

### Task 3: Charts

**Files:** Create `internal/service/health_charts.go`, `internal/service/health_charts_test.go`, `internal/service/health_charts_db_test.go`.

**Interfaces:**
- Consumes: Task 1 queries, Task 2 access sections.
- Produces:
  - `type ChartRange string` with `"7"`, `"30"`, `"90"`, `"all"`.
  - `type ChartIndex struct { Metrics []ChartMetricInfo; Ranges []ChartRange; LockedRanges []ChartRange }` where `ChartMetricInfo{ Metric domain.ChartMetric; Count int; Latest ChartPoint }`. `Ranges` are the ones the plan allows; `LockedRanges` the longer ones.
  - `type ChartPoint struct { At time.Time; DateOnly bool; Values map[string]float64; Source string /* "entry" | "measurement" */; ID uuid.UUID; LoggedBy *uuid.UUID; LoggedByName string }`. `Values` keys: `value` for single-number metrics, `systolic` and `diastolic` for blood pressure. Measurement points carry `At` = midnight workspace time of `measured_on` and `DateOnly = true`.
  - `func (s *HealthService) ChartIndex(ctx, a HealthActor) (ChartIndex, error)`
  - `func (s *HealthService) ChartPoints(ctx, a HealthActor, metric domain.ChartMetric, r ChartRange) ([]ChartPoint, error)`, ascending by `At`.
  - `func chartWindow(r ChartRange, historyDays *int, today time.Time, loc *time.Location) (since time.Time, ok bool)`: the start of the window in workspace time; `ok = false` when the range is longer than the plan allows (callers return `ErrUpgradeRequired{Limit: "history"}`).
  - Also used by Task 4: `func (s *HealthService) chartPointsBetween(ctx, a HealthActor, metric domain.ChartMetric, from, to time.Time) ([]ChartPoint, error)`.

- [ ] **Step 1: Write failing table tests** `TestChartWindow`:
  - range 7, Free, Jakarta, today 2026-12-24 → since 2026-12-18 00:00 +07
  - range 30 on Free → `ok = false`; range 90 on Starter → ok; range 90 on Pro → ok
  - `all` on Free → since = the Free window start, used for entries only (measurements are not filtered); `all` on Pro → zero time
  - `Asia/Jayapura`, now 2026-12-24 00:30 local → today is 2026-12-24
  - unknown plan → no cap (fail open, as `EnforceHistoryAccess`)
- [ ] **Step 2: Write failing database tests** `TestChartPoints`:
  - **local days (Review Focus 1):** BP at 06.30 Jakarta 6 days ago is in range 7; BP at 23.30 Jakarta 7 days ago is not
  - **weight merge:** measurements and entry weights come back in one ascending list; `Source` and `LoggedByName` are right; a measurement shows `DateOnly`
  - **plans (Review Focus 2):** on Free, `weight` + `all` returns a 2019-06-01 measurement and only entry weights from the last 7 days; `blood_pressure` + `30` → `ErrUpgradeRequired`; after switching the workspace from Pro to Free, a 20-day-old BP disappears and a 20-day-old measurement stays
  - **changes (Review Focus 4):** an edited temperature shows the new value; an undone (deleted) entry is gone; an entry whose `value_json` lacks `systolic` is skipped and the rest are returned
  - `height` + `7` with no measurements → empty list, no error
  - `all` for `blood_pressure` → validation error on `range`
  - a viewer and an assigned caregiver read; an unassigned caregiver is refused by the router (Task 5), so the service test only covers roles
- [ ] **Step 3: Write failing database tests** `TestChartIndex`: metrics appear only with data, in `domain.ChartMetrics` order; `Count` and `Latest` match; Free lists `Ranges ["7"]` and `LockedRanges ["30","90"]`; Pro lists all three and no locked ones.
- [ ] **Step 4: Implement.** Parse `value_json` per `domain.VitalSpecs`; a reading that fails to parse is skipped with `slog.Warn` carrying only the entry ID.
- [ ] **Step 5: Run** `go test ./internal/service -run 'Chart' -v`. Expected: PASS, no SKIP.
- [ ] **Step 6: Commit** `feat: add chart points for growth and vitals`.

---

### Task 4: Summary

**Files:** Create `internal/service/health_summary.go`, `internal/service/health_summary_test.go`, `internal/service/health_summary_db_test.go`.

**Interfaces:**
- Consumes: Task 1 queries, Task 3 `chartPointsBetween`, the step 1 card loader, the step 3 visit decryption (`openVisit`).
- Produces:
  - `type SummaryRequest struct { From, To string; Sections []string; Insurance bool }`
  - `type Summary struct` (json snake_case):
    - `recipient { name string; age_years *int }`, `from`, `to`, `created_on` (workspace today)
    - `sections []string`, echoing the request in canonical order `card, medication, visits, vaccines, charts`
    - `card *SummaryCard` — `allergy_status`, `allergies`, `conditions`, `blood_type`, `rhesus`, and `insurance *Insurance` only when requested
    - `medication []SummaryMedication` — `name`, `dose_text`, `times []string` ("07.00"), `given`, `refused_or_skipped`, `unrecorded`
    - `visits []Visit` (no files) in the period, oldest first
    - `vaccines []Vaccination` (no files), the full history, newest first
    - `charts []SummaryChart` — `metric`, `points []ChartPoint`, only for metrics with points in the period
    Sections not requested are `null`; requested sections with no data are empty arrays (or a card with `allergy_status` "unknown").
  - `func validateSummaryRequest(req SummaryRequest, today time.Time, historyDays *int) (from, to time.Time, sections []string, errs []RecipientError)`
  - `func (s *HealthService) Summary(ctx, a HealthActor, req SummaryRequest) (Summary, error)`

- [ ] **Step 1: Write failing table tests** `TestValidateSummaryRequest`:
  - `to` after today → `to`; `from` after `to` → `from`; malformed dates → their field
  - 91 days on Starter → `from`; 90 days on Starter → ok; 367 days on Pro → `from`; 366 on Pro → ok
  - unknown section → `sections`; empty `sections` → `sections`; duplicates are collapsed; order is canonical
- [ ] **Step 2: Write failing database tests** `TestSummary`:
  - Free → `ErrUpgradeRequired{Limit: "health_summary"}`; caregiver and viewer → `ErrForbidden`
  - every section filled: card allergies and conditions; medication counts for one plan replaced mid-period counted as one row; a visit inside and one outside the period; a 2025 vaccine included; BP points only inside the period
  - insurance only when `Insurance` is true
  - all sections requested on an empty recipient → every section present and empty, card with `allergy_status` "unknown"
  - **Review Focus 3:** with a card sealed under another key, `Summary` returns the card-unreadable error, not a summary; the same for a visit sealed under another key
  - `age_years` from the birth date in workspace time; nil without a birth date
- [ ] **Step 3: Implement.** Read only the requested sections. Nothing is written.
- [ ] **Step 4: Run** `go test ./internal/service -run 'Summary' -v`. Expected: PASS, no SKIP.
- [ ] **Step 5: Commit** `feat: add the health summary for the doctor`.

---

### Task 5: HTTP routes

**Files:** Create `internal/http/health_charts.go`, `internal/http/health_charts_test.go`. Modify `internal/http/health.go` (register), `internal/http/health_db_test.go`, `docs/RFC - CareLog Technical Architecture.md` §21.5 and §21.8 (shapes and the decisions above), `docs/PRD - CareLog MVP to Production.md` §6.12 status line.

**Interfaces:**
- Consumes: Tasks 2–4.
- Produces (all under `/api/v1/recipients/{recipientID}/health`, `Cache-Control: no-store` from the existing group):
  - `GET /charts` → `ChartIndex` as `{metrics: [{metric, count, latest}], ranges, locked_ranges}`
  - `GET /charts?metric=&range=` → `{metric, range, unit, points: [{at, date_only, values, source, id, logged_by, logged_by_name}]}`; `unit` from `domain.VitalSpecs` ("kg", "cm" for height). Unknown metric or range → 400 `validation_error`; locked range → 403 `upgrade_required`.
  - `POST /measurements` → 201 `Measurement`; `DELETE /measurements/{measurementID}` → 204
  - `GET /summary?from=&to=&sections=card,medication&insurance=1` → `Summary`
- Viewers must pass `RequireAssignmentAccess` (they already do for read routes) and reach `GET /charts`; check that nothing in the `/recipients/{id}` group refuses viewers before the service does.

- [ ] **Step 1: Write failing handler tests** (no DB, like `health_visits_test.go`): bad `metric`, bad `range`, bad `measurementID` and a malformed summary query all answer 400 before the service is called.
- [ ] **Step 2: Write failing DB-backed HTTP tests** in `health_db_test.go` (**Review Focus 5**):
  - viewer: 200 on both `GET /charts` forms; 403 on `POST /measurements`, `DELETE /measurements/{id}`, `GET /summary`, `GET /card`, `GET /medications`, `GET /vaccinations`, `GET /visits`
  - unassigned caregiver: 403 on `GET /charts`
  - owner: `DELETE /measurements/{id}` with an ID from another recipient → 404; `GET /summary` for another workspace's recipient → 404
  - Free owner: `GET /charts?metric=blood_pressure&range=30` → 403 `upgrade_required`; `GET /summary` → 403 `upgrade_required`
  - every response has `Cache-Control: no-store`
- [ ] **Step 3: Implement the handlers** and register them in `registerHealthRoutes`.
- [ ] **Step 4: Update the docs.** RFC §21.5 gets the shapes above; §21.8 gets the "Decisions This Plan Makes" rows for viewers, locked ranges, profile sync and the summary cap. The PRD status line says step 4 API built.
- [ ] **Step 5: Run** with the database: `go test ./...` (no SKIP in step 4 tests), `go vet ./...`, and `cd web && pnpm build` (generated constants changed). Expected: all PASS.
- [ ] **Step 6: Commit** `feat: add chart, measurement and summary routes`, then open PR 1.

---

### Task 6: Mockups (before any UI code)

**Files:** Create `docs/design/health-mockups/step4.html` and `docs/design/health-mockups/step4-screens.png`, numbered from 23, in the same style and generator approach as `step3.html`.

Screens, all 360px, light and dark:
- **23 · Grafik, blood pressure** (refines mockup 9): metric chips with data only; range chips; the SVG chart (solid systolic, dashed diastolic, labelled); a tapped point showing "134/82 · 17 Des, 07.05 · Anda"; the list below.
- **24 · Grafik, weight with "Semua":** measurement points marked as date only, entry points with time; the owner's "Tambah berat atau tinggi" button.
- **25 · Few points and plan lock:** one point ("Baru 1 catatan. Garis muncul setelah 2 catatan.") and, on Free, the 30 and 90 chips with a lock and "Paket Starter".
- **26 · Tambah berat atau tinggi sheet:** Tanggal, Berat (kg), Tinggi (cm), at least one required; and the delete confirm for a measurement row.
- **27 · Kesehatan tab for a viewer:** only the "Grafik" row; and the caregiver tab with its "Grafik" row ("Tekanan darah, berat badan").
- **28 · Ringkasan untuk dokter, form** (refines mockup 10): "Pilih" opens Dari/Sampai dates; a validation error for a period that is too long; the Free state (locked, with "Paket Starter" text, no form).
- **29 · A4 page** (refines mockup 11): every section, including an empty one ("Tidak ada kunjungan dokter dalam periode ini."), BPJS when ticked, and the "Cetak atau simpan PDF" button that does not print.

- [ ] **Step 1:** Build the page from the approved tokens, render the PNG (`scripts/lib/playwright.cjs`), and show both to the user.
- [ ] **Step 2:** **Stop until the user approves.** Record approval and any changes in `docs/design/health-records.md` (a new "Step 4" section) and in `docs/design/README.md` row 12.

---

### Task 7: Charts page (PR 2)

**Files:**
- Create: `web/src/lib/charts.ts`, `web/src/app/[locale]/recipients/[id]/health/charts/page.tsx`, `web/src/components/ui/{HealthChart,ChartPoints,ChartList,MeasurementSheet}.tsx`
- Modify: `web/src/app/[locale]/recipients/[id]/health-section.tsx`, `web/src/app/[locale]/recipients/[id]/page.tsx` (the tab for viewers), `web/src/app/[locale]/recipients/[id]/health/load.ts`, `web/src/messages/{id,en}.json`

**Interfaces:**
- Consumes: Task 5 routes; Task 6 mockups 23–27.
- Produces:
  - `charts.ts`: `ChartIndex`, `ChartPoint`, `ChartSeries`, `chartsApi.{index, points, addMeasurement, removeMeasurement}`, and `chartGeometry(points: ChartPoint[], keys: string[], box: {width: number; height: number; pad: number}): {paths: Record<string, string>; dots: {key: string; x: number; y: number; index: number}[]; yTicks: number[]}`. The y-axis spans min to max of the shown values with 10% headroom; no reference lines.
  - The page reads `?metric=&range=`; defaults: the first metric with data, range `7`.
  - `loadHealthPage(locale, recipientId, { allowViewer: true })` lets viewers in (default stays as today).

- [ ] **Step 1:** Tab: add the "Grafik" row (`LineChart` icon, testId `health-row-charts`) for every role, its detail listing metric names from `chartsApi.index`, or "Belum ada catatan" with no data. Viewers see the tab with only this row; the consent step never shows for them.
- [ ] **Step 2:** Page: metric chips (`chart-metric-{metric}`), range chips (`chart-range-{range}`, locked ones disabled with `Lock` and "Paket Starter"), `<HealthChart>` server SVG with `role="img"` and an `aria-label` naming the metric and range, `<ChartPoints>` client overlay whose 56px hit targets show the point's value, date and who (`chart-point-detail`), and `<ChartList>` (`chart-list`, newest first). Fewer than 2 points: the value and the hint, no SVG. "Anda" replaces the name when `logged_by` is the current user.
- [ ] **Step 3:** Owner only: "Tambah berat atau tinggi" (`chart-add-measurement`) opens `MeasurementSheet` (`#measurement-measured_on`, `#measurement-weight_kg`, `#measurement-height_cm`, `measurement-save`); measurement rows in the list have a delete button with a confirm step. Consent missing → the consent step, as in VaccineSheet.
- [ ] **Step 4:** Run `pnpm lint`, `pnpm build`, the i18n parity and coverage checks, and look at the page at 360px in light and dark for owner, caregiver and viewer against mockups 23–27.
- [ ] **Step 5: Commit** `feat: add growth and vitals charts`.

---

### Task 8: Summary form and A4 page

**Files:**
- Create: `web/src/lib/summary.ts`, `web/src/app/[locale]/recipients/[id]/health/summary/page.tsx`, `web/src/app/[locale]/recipients/[id]/health/summary/print/page.tsx`, `web/src/components/ui/SummaryForm.tsx`
- Modify: `health-section.tsx` (owner-only "Ringkasan untuk dokter" button, testId `health-summary`), `web/src/app/globals.css` (print rules), the app nav component(s) (`print:hidden`), `web/src/messages/{id,en}.json`

**Interfaces:**
- Consumes: Task 5 `GET /summary`; Task 7 `HealthChart`; Task 6 mockups 28–29.
- Produces: the print page reads `?from=&to=&sections=&insurance=` and renders the summary server-side.

- [ ] **Step 1:** Form (`/health/summary`, owner only via `loadHealthPage`): period chips `summary-period-30`, `-90`, `-custom` (Dari/Sampai date inputs), section checkboxes `summary-section-{name}` (all ticked by default), `summary-insurance` (unticked), and "Buka dan simpan PDF" (`summary-open`) navigating to the print page. On Free the page shows the locked state from mockup 28 and no form. Client validation mirrors `validateSummaryRequest`; server 400s map to the same messages.
- [ ] **Step 2:** Print page: the header (name, age, period, created date, the disclaimer line, testId `summary-disclaimer`), each requested section in canonical order with its empty text when empty (`summary-section-{name}`), charts drawn with `HealthChart` at print width, and "Cetak atau simpan PDF" (`summary-print`, calls `window.print()`) hidden in print.
- [ ] **Step 3:** Print CSS in `globals.css`: `@page { size: A4 portrait; margin: 15mm; }`; under `@media print` the light tokens apply whatever the theme, and the nav and buttons are hidden.
- [ ] **Step 4:** Check with Playwright `page.pdf({ format: "A4" })` on light and dark themes that the PDF has the disclaimer, no nav, and dark text on white. Run lint, build, parity and coverage.
- [ ] **Step 5: Commit** `feat: add the health summary page`.

---

### Task 9: End-to-end check

**Files:** Create `scripts/e2e-health-charts.cjs`, like `scripts/e2e-health-visits.cjs`.

- [ ] **Step 1: Write the script.** Sections:
  1. A caregiver logs BP 134/82 and weight 62.5 through the existing logging sheet. The owner's tab shows the "Grafik" row; the charts page shows both metrics; tapping the BP point shows "134/82" and the caregiver's name; the list has the same values.
  2. One point shows the hint, not an SVG; after a second BP (SQL-backdated 2 days) the SVG has two `path`s (systolic solid, diastolic dashed).
  3. The owner adds a 2019-06-01 weight through the sheet: `weight&range=all` shows it as date only, and `care_recipients.weight_kg` keeps its earlier profile value (Task 2's rule), checked in SQL.
  4. Free plan: the 30 and 90 chips are locked; `GET /charts?metric=blood_pressure&range=30` → 403; the summary page shows the locked state.
  5. Starter: summary with all sections and BPJS unticked: the print page has the disclaimer, an empty visits section text, no BPJS number; with BPJS ticked the number shows. `page.pdf` succeeds and the PDF text contains the disclaimer.
  6. A 120-day custom period on Starter shows the period error.
  7. Viewer: sees the tab with only "Grafik", opens the charts, has no add button; 403 on `/measurements` and `/summary`. Caregiver: no summary button; 403 on `/summary`.
  8. 56px targets, no horizontal scroll at 360px, no page errors, and light and dark screenshots when `E2E_SHOTS` is set.
- [ ] **Step 2: Run** it, plus `e2e-health-records`, `e2e-medication`, `e2e-health-visits`, `e2e-touch-targets` and `e2e-role-nav` (viewers now have a tab: update its expectation in the same commit and say so in the PR), against a local stack. Expected: all PASS.
- [ ] **Step 3: Final gate:**
  - `go test ./...` with `TEST_DATABASE_URL` (no SKIP in the step 4 tests), `go vet ./...`
  - `cd web && pnpm lint && pnpm build`
  - the i18n parity and coverage checks
  - **Commit** `test: cover charts and the health summary end to end`
  - Update PRD §6.12's status line and `docs/design/README.md`. Open PR 2.
