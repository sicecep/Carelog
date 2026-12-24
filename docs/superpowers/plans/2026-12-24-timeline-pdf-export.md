# Timeline PDF Export Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Owners on Starter/Pro download a recipient's Linimasa for a date range (≤31 days) as a real PDF file to send to family.

**Architecture:** A new owner-only endpoint `GET /api/v1/recipients/{recipientID}/timeline/export?from=&to=` validates plan, role, range and history window, loads entries, incidents and shifts for the range with three range queries, groups each day the way `web/src/lib/timeline.ts` does, and renders A4 pages with `go-pdf/fpdf` (Inter TTF embedded) straight to the response. The web side fetches it as a Blob (the API needs the `X-Workspace-ID` header, so a plain link can't work) and triggers a download from a bottom sheet on the Linimasa tab.

**Tech Stack:** Go 1.25, chi, sqlc, goose, `github.com/go-pdf/fpdf` (new, approved 2026-12-24), Next.js App Router + next-intl + Tailwind.

**Spec:** `docs/superpowers/specs/2026-12-24-timeline-pdf-export-design.md`

## Global Constraints

- Owner only. Plans Starter and Pro only (`PlanLimit.TimelineExport`). Free → `ErrUpgradeRequired{Limit: "timeline_export"}`.
- Range: `from`/`to` are workspace-timezone days, inclusive; `to` not in the future; `from <= to`; at most **31 days** (`to - from <= 30`); `from` inside the plan's history window (same rule as `validateSummaryRequest`).
- Nothing is stored; the PDF is built in memory and written to the response.
- Logs: recipient ID, day count, page count, duration. **Never** names, note text or PII.
- Names in the PDF: `COALESCE(full_name, username)` only, never email or phone; fallback label "Seseorang"/"Someone". Shown as first name · role, like the app.
- Filename: `linimasa-<slug of recipient name>-<from>_<to>.pdf` (slug: lowercase ASCII, `[a-z0-9-]`, empty → `penerima`).
- Language: the requesting user's `users.locale` (`id` default, `en`).
- Rate limit: `Name: "timeline_export"`, `Max: 20`, `Window: time.Hour`, `KeyFunc: middleware.KeyByUser`.
- Copy (ID): title "Linimasa: {name}", meta "{from} – {to} · dibuat {today}", empty day "Tidak ada catatan", photos "{n} foto", range error "Paling banyak 31 hari per file.", Free card "Unduh Linimasa ada di Paket Starter", button "Unduh PDF", footer "Hal. {n} dari {total}".
- Migrations are append-only; never edit `internal/store/generated/`; run `sqlc generate` and `go run ./cmd/gen-constants`.
- UI code only after the mockups (Task 6) are approved by the user.
- Done = `go test ./...`, `golangci-lint run`, `cd web && pnpm lint && pnpm build` all pass.

## Review Focus

1. **Midnight boundaries:** an entry at 23:30 WIB on the `to` day (16:30 UTC) is in; one at 00:10 WIB the day after `to` is out. Pinned in Task 2's DB test.
2. **Caregiver contact leak:** a phone-only caregiver (no full_name, no username) must render as "Seseorang", never the phone number. Pinned in Task 2 and Task 4.
3. **Another workspace's recipient** with a valid UUID → 404, with no PDF bytes. Pinned in Task 5.
4. **Very long note text / Indonesian and emoji characters** must not panic fpdf or overflow the page; emoji are dropped and other UTF-8 text renders. Pinned in Task 4.
5. **Pro plan (no history limit) asking for 2020 dates** within 31 days → allowed and returns empty days, not an error. Pinned in Task 3.

---

### Task 1: Plan flag `TimelineExport`

**Files:**
- Create: `migrations/20261225100000_timeline_export_plan.sql`
- Modify: `internal/domain/constants.go` (PlanLimit + PlanLimits), `internal/domain/constants_test.go`, `internal/tsgen/tsgen.go` (`writePlanLimits`), `web/src/lib/constants.generated.ts` (regenerated)
- Test: `internal/service/timeline_export_schema_db_test.go`

**Interfaces:**
- Produces: `domain.PlanLimit.TimelineExport bool` (json `timelineExport`); TS `PLAN_LIMITS[plan].timelineExport: boolean`.

- [ ] **Step 1: Failing tests.** In `constants_test.go` assert `free.TimelineExport == false`, `starter.TimelineExport == true`, `pro.TimelineExport == true`. In the new DB test (copy the fixture setup of `health_step4_schema_db_test.go`) query `SELECT plan, timeline_export FROM plan_configs` and require it equals `domain.PlanLimits[plan].TimelineExport` for every row.
- [ ] **Step 2:** `go test ./internal/domain/ ./internal/service/ -run 'PlanLimit|TimelineExportSchema'` → FAIL (field / column missing).
- [ ] **Step 3: Implement.** Migration up: `ALTER TABLE plan_configs ADD COLUMN timeline_export BOOLEAN NOT NULL DEFAULT false; UPDATE plan_configs SET timeline_export = true WHERE plan IN ('starter','pro');` down: drop column. Add the field after `HealthSummary` with comment `// TimelineExport unlocks the Linimasa PDF export.` Extend tsgen's type and row format with `timelineExport`. Run `goose ... up`, `go run ./cmd/gen-constants`.
- [ ] **Step 4:** Tests pass; `go test ./internal/tsgen/` passes.
- [ ] **Step 5: Commit** `feat: add timeline export plan flag`

### Task 2: Range queries

**Files:**
- Modify: `internal/store/queries/report_entries.sql`, `internal/store/queries/incidents.sql`, `internal/store/queries/shifts.sql`
- Test: `internal/service/timeline_export_db_test.go`

**Interfaces:**
- Produces (sqlc names; params via `sqlc.arg`):
  - `ListReportEntriesForRecipientRange(workspace_id, recipient_id, from_day date, to_day date)`: same columns as `ListReportEntriesByRecipientAndDate` plus `r.report_date`, with `contributor_name = COALESCE(u.full_name, u.username)` (nullable). Filter `r.report_date BETWEEN from_day AND to_day`. Order `r.report_date, e.occurred_at`.
  - `ListIncidentsForRecipientRange(workspace_id, recipient_id, timezone text, from_day, to_day)`: `i.*`, `COALESCE(u.full_name, u.username) AS reporter_name`, local day `(i.occurred_at AT TIME ZONE timezone)::date BETWEEN from_day AND to_day`. Order `occurred_at`.
  - `ListShiftsForWorkspaceRange(workspace_id, timezone text, from_day, to_day)`: `s.*`, `COALESCE(u.full_name, u.username) AS caregiver_name`, `u.id` role via `workspace_members`. Local check-in day in range. Order `checked_in_at`. This is workspace-wide, matching the on-screen Linimasa, which shows the day's workspace shifts.

- [ ] **Step 1: Failing DB test** `TestTimelineExportRangeQueries`: seed a workspace in `Asia/Jakarta`, one recipient, a caregiver user with phone only (no full_name/username), entries at `to`-day 23:30 WIB and at day-after-`to` 00:10 WIB, an incident and a shift likewise. Assert the in-range ones return, the out-of-range ones don't, and `contributor_name` / `reporter_name` / `caregiver_name` are NULL (not the phone) for the phone-only user.
- [ ] **Step 2:** `go test ./internal/service/ -run TestTimelineExportRangeQueries` → FAIL (undefined).
- [ ] **Step 3:** Add the queries; `sqlc generate`.
- [ ] **Step 4:** Test passes.
- [ ] **Step 5: Commit** `feat: add timeline range queries`

### Task 3: Service: validate, authorize, group days

**Files:**
- Create: `internal/service/timeline_export.go`, `internal/service/timeline_export_test.go`; extend `timeline_export_db_test.go`

**Interfaces:**
- Consumes: Task 1 flag, Task 2 queries, `workspaceLocation`, `workspaceToday`, `dayLayout`, `ErrUpgradeRequired`, `ErrValidation`, `ErrRecipientNotFound`.
- Produces:

```go
const MaxTimelineExportDays = 31

type TimelineExportRequest struct{ From, To string } // YYYY-MM-DD, inclusive
type TimelineExportActor struct {
    WorkspaceID, RecipientID, UserID uuid.UUID
    Role domain.Role
}
type ExportPeriod string // "morning" | "afternoon" | "evening" | "night" | "summary"
type ExportItemKind string // "entry" | "summary" | "incident" | "shiftStart" | "shiftEnd"

type ExportEntry struct {
    At time.Time; Category, Subcategory string
    ValueText *string; ValueNumber *float64; ValueJSON []byte
    PhotoCount int; IsSummary bool
    ByName string; ByRole domain.Role // ByName "" when unknown
}
type ExportSummaryRow struct{ Entry ExportEntry; Count int }
type ExportIncident struct {
    At time.Time; Type, Severity, Description string; ActionTaken *string
    PhotoCount int; ByName string
}
type ExportShift struct{ CheckedInAt time.Time; CheckedOutAt *time.Time; HandoffNote *string; ByName string }
type ExportItem struct {
    Kind ExportItemKind; At time.Time
    Entry *ExportEntry; Summary []ExportSummaryRow; Incident *ExportIncident; Shift *ExportShift
}
type ExportGroup struct{ Period ExportPeriod; Items []ExportItem }
type ExportDay struct {
    Date time.Time // local midnight
    EntryCount, FromSummary, IncidentCount int
    Groups []ExportGroup // empty → "Tidak ada catatan"
}
type TimelineExport struct {
    RecipientName, WorkspaceName, Locale string
    From, To, CreatedOn time.Time
    Location *time.Location
    Days []ExportDay // one per day From..To, empty days included
}

func validateTimelineExportRequest(req TimelineExportRequest, today time.Time, historyDays *int) (from, to time.Time, errs []RecipientError)
func groupExportDay(entries []ExportEntry, incidents []ExportIncident, shifts []ExportShift, loc *time.Location) []ExportGroup
func BuildTimelineExport(ctx context.Context, q *store.Queries, a TimelineExportActor, req TimelineExportRequest, now time.Time) (TimelineExport, error)
```

- [ ] **Step 1: Failing unit tests** (table-driven, testify/require), `today = 2026-12-24`:
  - `validateTimelineExportRequest`: 1–31 Dec on Pro → ok; 1 Dec–1 Jan (32 days) → error on `to` "at most 31 days per file"; `to` = 25 Dec → "cannot be in the future"; `from` after `to` → error on `from`; Starter `from` 2026-09-25 (outside 90 days) → error on `from`; Pro `from` 2020-01-01, `to` 2020-01-31 → ok; bad format → "must be a date (YYYY-MM-DD)".
  - `groupExportDay`, ported 1:1 from `buildTimeline` / `groupTimeline` / `summaryRows` in `web/src/lib/timeline.ts` with the period boundaries in `web/src/lib/today.ts` (morning 04–11, afternoon 11–15, evening 15–18, night otherwise): entries at 07:10, 12:00, 16:00 and 20:00 WIB give four groups in order; two summary entries from one person with the same category+subcategory give one `summary` group whose row has `Count 2`; consecutive items in the same period share a group; shift start and end become separate items.
- [ ] **Step 2:** `go test ./internal/service/ -run 'TimelineExport|GroupExportDay'` → FAIL.
- [ ] **Step 3: Implement.** `BuildTimelineExport` order: role must be `domain.RoleOwner`, else `ErrNotOwner{}` (`internal/service/incident.go`, 403 `forbidden`). Then get the workspace and plan (`known && !limit.TimelineExport` → `ErrUpgradeRequired{Limit: "timeline_export"}`), validate, `GetCareRecipient` (no rows → `ErrRecipientNotFound`), run the three queries, bucket by local day, build every day `From..To`, and set `Locale` from the user's `locale` (fallback `id`). `EntryCount`/`FromSummary`/`IncidentCount` match the on-screen `summary` line.
- [ ] **Step 4: DB tests** in `timeline_export_db_test.go`: caregiver → `ErrNotOwner`; Free owner → upgrade_required; recipient from another workspace → `ErrRecipientNotFound`; Starter owner over 3 days with data on day 2 only → `len(Days)==3`, days 1 and 3 have empty `Groups`.
- [ ] **Step 5:** All pass. **Commit** `feat: build timeline export data`

### Task 4: PDF renderer

**Files:**
- Create: `internal/pdf/timelinepdf/render.go`, `labels.go`, `labels_test.go`, `render_test.go`, `fonts/Inter-Regular.ttf`, `fonts/Inter-SemiBold.ttf`, `fonts/OFL.txt`
- Modify: `go.mod`, `go.sum` (`go get github.com/go-pdf/fpdf@latest`)

**Interfaces:**
- Consumes: `service.TimelineExport` and friends (Task 3), `domain.VitalSpecs` for units.
- Produces: `func Render(w io.Writer, e service.TimelineExport) (pages int, err error)` and `func Filename(e service.TimelineExport) string`.

- [ ] **Step 1: Failing tests.**
  - `labels_test.go` `TestLabelsMatchWebMessages`: read `../../../web/src/messages/{id,en}.json` and require every key in the Go tables equals the JSON value at `logging.subcategories.<cat>.<sub>`, `categories.<cat>`, `incidents.types.<t>`, `timeline.period.<p>`, `timeline.summaryGroup`, `timeline.roleOwner`, `timeline.roleCaregiver`, `timeline.someone`, and that every subcategory in `web/src/lib/log-subcategories.ts` (mirror the list in the test) has a Go label.
  - `render_test.go`: a 3-day export (one empty day, one day with each item kind, an 8,000-character note containing "ñ é ü 你好 😀") → output starts with `%PDF-`, `pages >= 2`, no error. An export with 31 days × 40 entries renders in under 3 s (`testing.Short()` skips). `Filename` for "Eyang Putri" 2026-12-01..07 → `linimasa-eyang-putri-2026-12-01_2026-12-07.pdf`; for "李" → `linimasa-penerima-…`.
- [ ] **Step 2:** `go test ./internal/pdf/...` → FAIL.
- [ ] **Step 3: Implement.** Download Inter Regular and SemiBold static TTFs and the OFL licence from the official rsms/inter release; embed them with `//go:embed fonts/*.ttf` and `AddUTF8FontFromBytes`. Strip runes outside the Basic Multilingual Plane and emoji before writing (Inter has no glyphs for them). A4 portrait, 16 mm margins. Page 1 header: title, meta line, workspace name. Footer on every page: "Hal. {n} dari {total}" (`AliasNbPages`). Per day: day heading ("Senin, 1 Des 2026" in the locale), count line, then groups. Row: time `15.04` (ID) or `15:04` (EN) · category colour dot (hex from `docs/design/brand-v2.md` §9 category colours) · title · "{first name} · {role}". Detail lines under it: dose (`value_json` with `plan_id`+`status`: "{dose} · {status label}"), vitals ("{value} {unit}" or "{sys}/{dia} {unit}" via `domain.VitalSpecs`), `×{n}`, note text (`MultiCell`), "{n} foto". Incidents: type · severity, description, action taken. Shifts: "Mulai shift"/"Selesai shift" + handoff note. Empty day: "Tidak ada catatan". Never split a day heading from its first row (check remaining height).
- [ ] **Step 4:** Tests pass; `go vet ./internal/pdf/...` clean.
- [ ] **Step 5: Commit** `feat: render timeline export PDF`

### Task 5: Handler and route

**Files:**
- Modify: `internal/http/reports.go` (handler), `internal/http/recipients.go` (route inside the existing `h.Reports != nil` block), `internal/http/routes_registered_test.go`
- Create: `internal/http/timeline_export_test.go`

**Interfaces:**
- Consumes: `service.BuildTimelineExport`, `timelinepdf.Render`, `timelinepdf.Filename`.
- Produces: `GET /api/v1/recipients/{recipientID}/timeline/export` → 200 `application/pdf`, `Content-Disposition: attachment; filename="…"`, `Cache-Control: no-store`; errors use the standard JSON envelope.

- [ ] **Step 1: Failing tests.** Add the route to `routes_registered_test.go`. In `timeline_export_test.go` (use the DB-backed harness `health_db_test.go` uses): owner on Starter → 200, the headers above, body starts with `%PDF-`; caregiver → 403 JSON; Free → `upgrade_required`; 32 days → 400 with a field error on `to`; another workspace's recipient → 404 and the body is JSON, not PDF.
- [ ] **Step 2:** `go test ./internal/http/ -run 'TimelineExport|RoutesRegistered'` → FAIL.
- [ ] **Step 3: Implement** `handleExportTimeline`: build the actor like `healthActor`, call the service, render into a `bytes.Buffer` first (so a render error still returns a JSON 500, not half a PDF), then write the headers and body. Register `r.With(middleware.RateLimitMiddleware(deps-limiter…)).Get("/timeline/export", …)` with the limiter settings in Global Constraints. If `RecipientHandlers` has no limiter, thread `deps.Limiter` and the logger through the struct. Log with `logger.Info("timeline export", "recipient_id", …, "days", …, "pages", …, "ms", …)`.
- [ ] **Step 4:** Tests pass; `go test ./...` and `golangci-lint run` are green.
- [ ] **Step 5: Commit** `feat: add timeline PDF export endpoint`

### Task 6: Mockups (gate: stop for user approval)

**Files:**
- Create: `docs/design/timeline-export-mockups/timeline-export.html`, `timeline-export.png`

- [ ] **Step 1:** Build a 360px HTML mockup, light and dark, in the style of `docs/design/health-mockups/step4.html`. Show: (a) the Linimasa tab with the owner-only "Unduh PDF" action next to the date nav; (b) the bottom sheet with Dari / Sampai (default the last 7 days), the hint "Paling banyak 31 hari per file." and the "Unduh PDF" button; (c) the range-too-long and outside-history errors under the field; (d) the loading state on the button ("Menyiapkan PDF…"); (e) the Free locked card "Unduh Linimasa ada di Paket Starter"; (f) one rendered A4 page. For (f), screenshot the real Task 4 output.
- [ ] **Step 2:** Screenshot it with Playwright to `timeline-export.png`, show the user, and **wait for approval**. Apply feedback before Task 7.
- [ ] **Step 3: Commit** `docs: add timeline export mockups`

### Task 7: Web: sheet, download, e2e

**Files:**
- Modify: `web/src/lib/api-client.ts`, `web/src/app/[locale]/recipients/[id]/page.tsx`, `web/src/messages/id.json`, `web/src/messages/en.json`
- Create: `web/src/components/ui/TimelineExportSheet.tsx`, `scripts/e2e-timeline-export.cjs`

**Interfaces:**
- Consumes: the endpoint from Task 5; `PLAN_LIMITS[plan].timelineExport` from Task 1; `BottomSheet`, `Button`, `Input`, toasts (Sonner, see the `carelog-ui-libraries` skill).
- Produces: `timelineApi.exportPdf(workspaceId: string, recipientId: string, from: string, to: string): Promise<{ blob: Blob; filename: string }>`, which throws `APIError` from the JSON envelope on a non-2xx response.

- [ ] **Step 1: Implement `exportPdf`.** Use `fetch` with `credentials: "include"` and `X-Workspace-ID`. On `res.ok` read `blob()` and parse the filename from `Content-Disposition`. Otherwise parse JSON and throw `APIError`.
- [ ] **Step 2: Build `TimelineExportSheet`** (`"use client"`), props `{ workspaceId, recipientId, today: string, minDate: string | null }`. Validate the range client-side with the same rules as the API, so errors show under the field before any request. On submit, call `exportPdf`, then `URL.createObjectURL` → a temporary `<a download={filename}>` click → `revokeObjectURL`. Show an error toast on failure. Build it to match the approved mockup.
- [ ] **Step 3: Wire into `page.tsx`.** Show the action only when `role === "owner"`. When `!PLAN_LIMITS[plan].timelineExport`, open the locked card instead of the form. Add ID/EN keys under a new `timelineExport` namespace with the copy from Global Constraints.
- [ ] **Step 4: e2e** `scripts/e2e-timeline-export.cjs` (pattern of `scripts/e2e-health-charts.cjs`): a Starter owner opens the sheet, keeps the default range, downloads, and the saved file starts with `%PDF-` and its name matches `linimasa-*.pdf`. 40 days → field error, no request. A caregiver doesn't see the action. A Free owner sees the locked card.
- [ ] **Step 5:** `cd web && pnpm lint && pnpm build` and the e2e pass; `go test ./...` still passes.
- [ ] **Step 6: Commit** `feat: download Linimasa as PDF`

### Task 8: Docs

**Files:**
- Modify: `docs/PRD - CareLog MVP to Production.md` (add `RPT-008 Linimasa PDF export` in the reporting table with the acceptance criteria from the spec §5–6; update the P2 "PDF export" rows to point to it), `docs/RFC - CareLog Technical Architecture.md` (§6.2 route table), `docs/design/README.md`
- Create: `docs/design/timeline-export.md` (status, roles, layout, states, copy; link the mockups)

- [ ] **Step 1:** Write the docs.
- [ ] **Step 2: Commit** `docs: document timeline PDF export`
