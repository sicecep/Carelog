# Plan Gating (health records on Starter, shifts on Pro, Pro capped at 10) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Free keeps only the allergy banner, the allergy list and emergency contacts. The rest of the health card, the medication schedule, vaccines and doctor visits move to Starter. Shifts (check-in/out, handoff, shift cards, shift history, digest shift times) become Pro only. Pro is capped at 10 active recipients.

**Architecture:** A new `plan_configs.health_records` flag (mirrored in `domain.PlanLimit.HealthRecords` and `PLAN_LIMITS`) is the single switch. `HealthService` reads it once per call through one helper and either refuses (`403 upgrade_required`, limit `health_records`) or trims (the card, doses, overview). The two sweeps join `plan_configs` so Free workspaces get no dose or check-up notifications. The web reads `plan` (already in `HealthPageContext`) and `overview.health_records_locked` and shows locked states. A second flag `plan_configs.shifts` (Pro only) gates the shift routes, the digest's shift times and the web's shift row, cards and history page the same way. The Pro cap is a data change plus one shared quota check that recipient reactivation also uses.

**Tech Stack:** Go 1.25, chi, sqlc v1.31.1, pgx v5, goose, testify; Next.js 16 App Router, next-intl, Tailwind v4; Playwright e2e scripts in `scripts/*.cjs`.

**Spec:** the user's decisions of 2026-12-24 (memory `carelog-plan-gating-2026-12`):
1. Free keeps the allergy banner, allergy list and emergency contacts. Locked on Free: blood type/rhesus, conditions, doctor, insurance/BPJS, other notes, the medication schedule, vaccines and doctor visits.
2. Locks apply at release to existing Free workspaces. Data is kept and shows again after an upgrade. Dose reminders stop on Free. Screens say "ada di Paket Starter".
3. Pro is capped at 10 recipients. Existing Pro workspaces over 10 keep all of them but cannot add more.
4. Charts unchanged (Free 7 days). The doctor summary stays Starter/Pro.
5. Shifts are Pro only (user, 2026-12-24): Free and Starter lose check-in/out, the handoff banner, timeline shift cards, shift history and shift times in the digest. Same policy as health: at release, history kept and shown again after upgrading to Pro. Locked screens say "ada di Paket Pro".
6. Update the PRD plans table and the pricing copy. 360px mockups of the locked states must be approved before UI code.

## Global Constraints

- Branches from `development`, named `agent/<short-description>`; PRs target `development`; no stacked PRs.
- Migrations are append-only; never edit `internal/store/generated/` (run `go run github.com/sqlc-dev/sqlc/cmd/sqlc@v1.31.1 generate`).
- Never delete or rewrite stored health data on downgrade. A Free save of the card must keep the locked fields exactly as stored.
- Logs and errors carry IDs only, no health values, names or diagnoses.
- Unknown plans fail open, like `EnforceHistoryAccess` and `Summary`.
- UI: DESIGN.md tokens only (no `dark:`, no raw palette classes), 16px minimum text, 56px touch targets, Lucide icons, Server Components by default. Copy says "Riwayat kesehatan", never "Rekam medis".
- Locked copy (id): title pattern "{Fitur} ada di Paket Starter" (shifts: "ada di Paket Pro"); English "{Feature} is on the Starter plan" / "on the Pro plan".
- No UI code before the user approves the Task 4 mockups.
- Done means `go test ./...` (14 ok packages) and `cd web && pnpm build` both pass.

## Review Focus

1. **A Free owner saves allergies on a card that has a blood type from Starter days.** The blood type, conditions, doctor, insurance and notes must still be there after an upgrade. (Task 1, `TestSaveCard_FreeKeepsLockedFields`)
2. **A caregiver on Free opens the card from the High/Emergency incident sheet.** Allergies and contacts must show, never a locked page or an error. (Task 1 `TestCard_FreeReturnsAllergiesAndContacts`; Task 5 e2e)
3. **A Free workspace with active medication plans.** Hari Ini must show no doses and no load error. The sweep must create no "Belum dicatat" rows or notifications. A dose POST must be refused. (Task 2 `TestSweep_SkipsFreeWorkspaces`, `TestDoses_FreeReturnsEmpty`; Task 5 e2e)
4. **A Pro workspace with 12 active recipients.** Listing and editing work. Creating a recipient and restoring an archived one are refused. (Task 1 `TestRecipientQuota_ProOverCap`, `TestReactivate_RespectsQuota`)
5. **A workspace upgrades from Free to Starter.** Everything shows again on the next request with no cache or stale state. The gate reads `workspaces.plan` on every call. (Task 1 `TestHealthGate_UpgradeRestores`)
6. **A caregiver is checked in when the workspace's plan stops including shifts (release day or a Pro downgrade).** They can still end that shift (check-out and `GET /shifts/active` keep working), and Hari Ini shows the row only while it is open. No new check-in. (Task 3 `TestShiftGate_OpenShiftCanClose`; Task 5 e2e)

---

### Task 1: API gate, Pro cap, quota on reactivate (PR 1, `agent/plan-gating-api`)

**Files:**
- Create: `migrations/20261226100000_plan_gating.sql`
- Modify: `internal/domain/constants.go` (PlanLimit, PlanLimits), `internal/domain/constants_test.go` (TestPlanLimits)
- Modify: `internal/tsgen/tsgen.go` (emit `healthRecords`), regenerate `web/src/lib/constants.generated.ts`
- Modify: `internal/service/recipient.go` (ErrUpgradeRequired.Message, new `CheckRecipientQuota`), `internal/http/recipients.go:676-700` (reactivate uses it)
- Modify: `internal/service/health_card.go` (checkAccess, Card, SaveCard, Overview), `internal/service/health_access.go` (gate helper)
- Modify: `internal/service/medication_plan.go`, `medication_dose.go`, `vaccination.go`, `health_visit.go`, `health_files.go` (pass through the gate)
- Test: `internal/service/plan_gating_db_test.go` (new), `internal/service/health_step4_schema_db_test.go` pattern for the column check

**Interfaces:**
- Produces:
  - `domain.PlanLimit.HealthRecords bool`: Free false, Starter true, Pro true. Pro `MaxRecipients: intPtr(10)`.
  - TS `PlanLimit.healthRecords: boolean`. `PLAN_LIMITS.pro.maxRecipients === 10`.
  - `service.ErrUpgradeRequired{Limit: "health_records"}` → 403 `upgrade_required`.
  - `func (s *HealthService) healthRecordsAllowed(ctx context.Context, workspaceID uuid.UUID) (bool, error)`. It reads `GetWorkspace` then `domain.LimitsFor`; an unknown plan returns true.
  - `func CheckRecipientQuota(ctx context.Context, q *store.Queries, workspaceID uuid.UUID) error` returns `ErrUpgradeRequired{Limit: "profile"}` when active count >= `MaxRecipients`.
  - Card JSON on Free: `{allergy_status, allergies, contacts, updated_at, locked: true}`. Locked fields are absent (omitempty), not empty strings. `StoredHealthCard` gains `Locked bool json:"locked,omitempty"`.
  - Overview JSON gains `health_records_locked: bool`. When true, `vaccination_count` is 0, `medication` is its zero value and `visits` is null.

- [ ] **Step 1: Migration.**
  - Up: `ALTER TABLE plan_configs ADD COLUMN health_records BOOLEAN NOT NULL DEFAULT false; UPDATE plan_configs SET health_records = true WHERE plan IN ('starter','pro'); UPDATE plan_configs SET max_recipients = 10 WHERE plan = 'pro';`
  - Down: drop the column; `UPDATE plan_configs SET max_recipients = NULL WHERE plan = 'pro'`.
  - Run goose up on `carelog_health_test` and `carelog_e2e3`.
- [ ] **Step 2: Failing tests.**
  - `TestPlanLimits`: `require.False(t, free.HealthRecords)`, `require.True(t, starter.HealthRecords)`, `require.True(t, pro.HealthRecords)`, `require.Equal(t, 10, *pro.MaxRecipients)` (replaces the `Nil` assertion).
  - DB test: `plan_configs` `health_records` = `{"free":false,"starter":true,"pro":true}` and pro `max_recipients` = 10.
  - In `plan_gating_db_test.go`, table-driven over plan ∈ {free, starter}:
    - `TestHealthGate_RefusesOnFree`: MedicationPlans, AddMedicationPlan, Vaccinations, AddVaccination, Visits, AddVisit, the vaccine/visit photo upload and RecordDose return `ErrUpgradeRequired{Limit:"health_records"}` on free and no error on starter.
    - `TestCard_FreeReturnsAllergiesAndContacts`: a card saved on starter with blood type "A", conditions, a doctor, BPJS and notes; switch to free. Card returns allergies and contacts, `Locked == true`, and empty BloodType/Conditions/Doctor/Insurance/OtherNotes. Run for the owner and the caregiver.
    - `TestSaveCard_FreeKeepsLockedFields`: on free, save a new allergy with BloodType "B" in the input. Switch to starter, read the card: the allergy is new, BloodType is still "A", and the other locked fields are unchanged.
    - `TestSaveCard_FreeFirstCard`: on free with no card yet, save allergies and contacts, and get back only those.
    - `TestOverview_FreeLocked`: `HealthRecordsLocked == true`, `VaccinationCount == 0`, `Visits == nil`, and allergies still present.
    - `TestHealthGate_UpgradeRestores`: free refuses; `UPDATE workspaces SET plan='starter'`; the same service value then allows it.
    - `TestRecipientQuota_ProOverCap`: Pro with 12 active recipients (inserted with the trigger disabled for the fixture). CreateRecipient → `ErrUpgradeRequired{Limit:"profile"}`; UpdateRecipient succeeds.
    - `TestReactivate_RespectsQuota`: Free with 2 active and 1 archived. Restore → 403 `upgrade_required`; after archiving one, restore succeeds.
    - `TestUpgradeRequired_ProfileMessage`: the message contains no "Free plan".
- [ ] **Step 3: Run the tests and see them fail.** Run `env -u REDIS_URL -u DATABASE_URL TEST_DATABASE_URL=... go test ./internal/domain ./internal/service -run 'PlanLimits|HealthGate|Card_Free|SaveCard_Free|Overview_Free|RecipientQuota|Reactivate|UpgradeRequired'`. Expected: FAIL (undefined `HealthRecords` / assertions).
- [ ] **Step 4: Implement.**
  - The domain field and map; tsgen `healthRecords` (then regenerate).
  - `checkAccess`: after the role check, for sections Medication, Vaccines and Visits, call `healthRecordsAllowed` and return the error when false. Card, Overview, Charts and Summary are not gated there.
  - `Card` trims through `func freeCard(c StoredHealthCard) StoredHealthCard`.
  - `SaveCard` on Free loads the stored card and overwrites only `AllergyStatus`, `Allergies` and `Contacts` from the input before sealing. The version check is unchanged.
  - `RecordDose` goes through the gate.
  - Message cases: `"health_records"` → "Medication, vaccines, doctor visits and the full health card are on the Starter plan."; `"profile"` → "You have reached the profile limit on your plan. Upgrade to add more."
  - CreateRecipient and the reactivate handler both call `CheckRecipientQuota` inside the transaction.
- [ ] **Step 5: Run the tests and see them pass.** Then run `go test ./...` (14 ok) and `golangci-lint run`.
- [ ] **Step 6: Commit** "feat: gate health records to Starter and cap Pro at 10 recipients".

### Task 2: Sweeps and doses skip Free (PR 1, same branch)

**Files:**
- Modify: `internal/store/queries/medication.sql` (`ListSweepMedicationPlans`), `internal/store/queries/health_visits.sql` (`ListUpcomingCheckups`); regenerate sqlc
- Test: `internal/service/plan_gating_db_test.go`, `internal/jobs/health_test.go`

**Interfaces:**
- Consumes: the `plan_configs.health_records` column (Task 1).

- [ ] **Step 1: Failing tests.**
  - `TestSweep_SkipsFreeWorkspaces`: a free workspace and a starter workspace, each with a plan whose dose is 70 minutes late. `SweepUnrecordedDoses` returns 1; the free workspace has 0 `medication_doses` rows and 0 notifications.
  - `TestCheckupSweep_SkipsFree`: the same shape for a visit with `next_visit_on` tomorrow at 09:30 workspace time.
  - `TestDoses_FreeReturnsEmpty`: `Doses` on free → `len == 0`, `err == nil`, for the owner and the caregiver.
- [ ] **Step 2: Run them and see them fail.** Expected: the sweep returns 2 / a notification exists.
- [ ] **Step 3: Implement.** `Doses` on Free returns `[]DoseView{}, nil` (Hari Ini shows nothing, never an error). In both queries add `JOIN plan_configs pc ON pc.plan = w.plan AND pc.health_records`. Unknown plans have no row and are skipped; that is acceptable for a background job, and the ruling goes in the PR. Run sqlc generate.
- [ ] **Step 4: Run the tests and see them pass.** `go test ./...` → 14 ok.
- [ ] **Step 5: Commit** "feat: stop dose and check-up reminders on the Free plan".

### Task 3: Shifts are Pro only, API (PR 1, same branch)

**Files:**
- Modify: `migrations/20261226100000_plan_gating.sql` (same new migration as Task 1). Up: `ALTER TABLE plan_configs ADD COLUMN shifts BOOLEAN NOT NULL DEFAULT false; UPDATE plan_configs SET shifts = true WHERE plan = 'pro';`. Down: drop it.
- Modify: `internal/domain/constants.go` (`PlanLimit.Shifts bool`: Free false, Starter false, Pro true), `internal/tsgen/tsgen.go` (`shifts: boolean`), regenerate the TS constants
- Modify: `internal/http/shifts.go` (check-in and list gated), `internal/service/digest.go:94-110` (skip shift summaries)
- Test: `internal/http/shifts_plan_test.go` (new, DB-backed like `shifts_history_test.go`), `internal/service/digest_test.go` or a DB test next to it

**Interfaces:**
- Produces:
  - `func ShiftsAllowed(ctx context.Context, q *store.Queries, workspaceID uuid.UUID) (bool, error)` in `internal/service/shift.go`; unknown plans → true.
  - `ErrUpgradeRequired{Limit: "shifts"}` → 403 `upgrade_required`, with message "Shifts are on the Pro plan."
  - TS `PLAN_LIMITS[plan].shifts`.

- [ ] **Step 1: Failing tests.**
  - `TestPlanLimits`: `Shifts` is false, false, true; the DB column check gives `{"free":false,"starter":false,"pro":true}`.
  - `TestShiftGate`, table-driven over free, starter and pro. `POST /shifts/check-in` gives 403 `upgrade_required` on free and starter, and 201 on pro. `GET /shifts/` gives 403 on free and starter, and 200 on pro.
  - `TestShiftGate_OpenShiftCanClose`: open a shift on pro, then switch to starter. `GET /shifts/active` gives 200 with the shift; `POST /shifts/check-out` gives 200.
  - `TestDigest_NoShiftsBelowPro`: a starter workspace with a completed shift today has an empty `Shifts` in the built digest; the same data on pro has 1.
- [ ] **Step 2: Run and see them fail.** Run `go test ./internal/domain ./internal/http ./internal/service -run 'PlanLimits|ShiftGate|Digest_NoShifts'`. Expected: FAIL.
- [ ] **Step 3: Implement.** Check-in and list call `ShiftsAllowed` first; active and check-out are not gated. The digest skips `SummarizeShiftsByRecipientAndDate` when the workspace's plan has no shifts.
- [ ] **Step 4: Run and see them pass.** `go test ./...` gives 14 ok.
- [ ] **Step 5: Commit** "feat: make shifts a Pro feature". Open PR 1 to `development`.

### Task 4: 360px mockups for approval (no app code)

**Files:**
- Create: `docs/design/plan-gating-mockups/*.html` and the 360px PNGs, using DESIGN.md tokens and the `SummaryLocked` look (warning-soft lock tile, heading, body, muted hint).

Screens, light and dark:
- **A, Kesehatan tab, Free owner.**
  - The allergy banner and the card row stay; the card row detail reads "Alergi & kontak darurat".
  - The Obat, Vaksin and Kunjungan dokter rows show a Lock icon and a "Paket Starter" chip instead of a count. They still open their page.
  - Charts are unchanged.
- **B, Kartu kesehatan, Free.** Allergies and emergency contacts are editable as today. One locked card replaces the other sections: "Golongan darah, kondisi, dokter dan BPJS ada di Paket Starter", with body "Data yang sudah diisi tetap tersimpan dan muncul lagi setelah upgrade."
- **C, Jadwal obat page, Free.** A `HealthLocked` card: "Jadwal obat ada di Paket Starter". Body: "Atur jadwal, catat dosis, dan dapat pengingat 'Belum dicatat'." Hint: "Data yang sudah diisi tetap tersimpan." Vaksin and Kunjungan use the same component with their own titles.
- **D, Profil list, Pro at 10.** The existing at-limit state with copy "10 dari 10 profil · paket Pro".
- **E, Hari Ini, caregiver on Starter.** No shift row under the recipient card. A second state shows a shift still open from before the change: the row with "Akhiri shift" only.
- **F, Riwayat shift page (/shifts), owner on Starter.** `HealthLocked`-style card titled "Riwayat shift ada di Paket Pro", with body "Catat jam masuk dan pulang pengasuh, serah terima antar shift, dan lihat riwayatnya." and hint "Riwayat yang sudah ada tetap tersimpan."
- **G, Linimasa, owner on Starter.** No shift cards; the rest unchanged.

- [ ] **Step 1:** Render each screen at 360×(content) with Playwright and show them inline.
- [ ] **Step 2: STOP.** Get the user's approval or changes before Task 5.

### Task 5: Web locked states (PR 2, `agent/plan-gating-web`, after PR 1 merges)

**Files:**
- Create: `web/src/components/ui/HealthLocked.tsx`, a server component. Props: `{ title: string; body: string; hint: string; testId: string }`. `SummaryLocked` is refactored to use it.
- Modify: `web/src/app/[locale]/recipients/[id]/health-section.tsx` (locked rows when `overview.health_records_locked`)
- Modify: `web/src/app/[locale]/recipients/[id]/health/{medications,vaccines,visits}/page.tsx`. When `!PLAN_LIMITS[plan]?.healthRecords`, render `HealthLocked` and skip the fetch. A `403 upgrade_required` from the API also renders it (plan read failed or changed mid-session).
- Modify: `web/src/app/[locale]/recipients/[id]/health/card/page.tsx` and its form. When `card.locked`, show only allergies and contacts, plus the locked note. Save sends only those fields.
- Modify: `web/src/app/[locale]/dashboard/page.tsx` (no doses section when `doses` is empty on Free; skip the fetch when `!healthRecords`)
- Modify: `web/src/lib/api-client.ts` / health types: `locked?: boolean` on the card, `health_records_locked: boolean` on the overview (match the API JSON)
- Modify: `web/src/messages/{id,en}.json`: keys `healthLockedHint`, `medicationsLockedTitle/Body`, `vaccinesLockedTitle/Body`, `visitsLockedTitle/Body`, `cardLockedTitle/Body`, `planStarterChip`, `cardRowFreeDetail`, and the landing `freeHealth` ("Alergi & kontak darurat").
- Modify: `web/src/app/[locale]/page.tsx`: add `t("freeHealth")` to `freeItems`.
- Modify (shifts): `web/src/app/[locale]/dashboard/page.tsx`: render `ShiftRow` only when `PLAN_LIMITS[plan].shifts` or `activeShift` exists. `web/src/app/[locale]/recipients/[id]/page.tsx`: skip `shiftApi.list` and the shift cards when `!shifts`. `web/src/app/[locale]/shifts/page.tsx`: the locked card instead of the list (also on a 403 `upgrade_required`). Messages `shiftsLockedTitle/Body/Hint`.

- [ ] **Step 1: Failing e2e** `scripts/e2e-plan-gating.cjs`. Fixture: a Free workspace via SQL with a card that has a blood type, one medication plan with a dose due now, one vaccine and one visit.
  - The Kesehatan tab shows `health-row-medications` with the "Paket Starter" chip; the allergy banner is visible.
  - `/health/medications` shows `health-locked-medications`. The same holds for vaccines and visits.
  - The card page shows the allergies and `card-locked`, and no blood type text. Saving a new allergy succeeds.
  - Hari Ini (owner and caregiver) shows no dose list and no `today-doses-error`.
  - Switch the plan to starter: the blood type and the medication list are back.
  - Pro with 10 active: the add-profile button is in its at-limit state.
  - Shifts on a Starter fixture: caregiver Hari Ini has no `shift-row`; with an open shift seeded, the row shows and check-out works, then the row is gone. The owner's `/shifts` shows `shifts-locked`; Linimasa has no `shift-card`. On Pro all three are back.
- [ ] **Step 2: Run it and see it fail.** Command: `/tmp/carelog-step4/e2e.sh scripts/e2e-plan-gating.cjs`. Expected: FAIL at the first locked assertion.
- [ ] **Step 3: Implement to the approved mockups.**
- [ ] **Step 4: Run it and see it pass.** Also re-run `e2e-health-records`, `e2e-medication`, `e2e-health-visits` and `e2e-health-charts`. Their fixtures need `plan='starter'` where they assumed Free; record that as a ruling. Then `pnpm lint` and `pnpm build`.
- [ ] **Step 5: Commit** "feat: show health records as a Starter feature on Free".

### Task 6: PRD and pricing copy (PR 2, same branch)

**Files:** `docs/PRD - CareLog MVP to Production.md`

- [ ] **Step 1:** Replace the §6.12 Plans table with these rows:
  - "Allergies and emergency contacts | Yes | Yes | Yes"
  - "Health card (other fields), medication schedule, vaccines, doctor visits | — | Yes | Yes"
  - "Charts | Last 7 days | Last 90 days | All"
  - "Health summary | — | Yes | Yes"

  In §6.3 Shift tracking, add the note: "Pro plan only. On Free and Starter, existing shift history is kept and shows again after upgrading; an open shift can still be ended." RPT-004 and RPT-007 (2) get the same "(Pro)" tag.

  Replace the paragraph with: "Allergies and emergency contacts are never behind a paywall. On Free, other health data already saved is kept and shows again after an upgrade; dose and check-up reminders stop. Vaccines, visits and owner-added weight and height are not cut by the plan's history limit."
- [ ] **Step 2:** In the Business Model Summary and the pricing tables (~lines 60–64, 438–445), Pro becomes "Up to 10 profiles, unlimited caregivers…". Add to Starter: "health records (medication schedule, vaccines, doctor visits)". Add to Pro: "shift check-in/out and shift history". Add one line: "Pro workspaces with more than 10 profiles before this change keep them but cannot add more."
- [ ] **Step 3:** Run `go test ./...` and `cd web && pnpm build`, commit "docs: update plans for health records and the Pro profile cap", and open PR 2 to `development`.
