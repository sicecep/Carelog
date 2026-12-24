# "Kapan?" parts of the day + manual time — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The shared "Kapan?" step offers Pagi/Siang/Sore/Malam with their own half-hour tiles, "Lebih awal" for the previous range, and a native hour:minute field.

**Architecture:** Pure time logic lives in `web/src/lib/backfill.ts` (no React, no i18n) and is unit-tested with `node --test` (Node 24 strips TS types; no new dependency). `TimeStep` in `web/src/components/ui/sheet-fields.tsx` renders it; the logging and incident sheets pick it up unchanged. No API change: the sheet still sends one instant.

**Tech Stack:** Next.js 16 / React client component, next-intl, Tailwind v4, node:test, Playwright (`playwright-core` 1.64.1, `page.clock`).

**Spec:** `docs/superpowers/specs/2026-12-24-time-picker-ranges-design.md` · mockups `docs/design/time-picker-mockups/index.html`

## Global Constraints

- Parts: Pagi 05–11 (default 08.00), Siang 11–15 (12.00), Sore 15–18 (16.00), Malam 18–24 (19.00). Early range 00–05 is reachable only through "Lebih awal" from Pagi.
- Today only; never a time later than the moment the sheet opened (`when.openedAt`).
- Choice B: tapping a part selects its time immediately and keeps the step open.
- Native `<input type="time">`; no new dependency.
- Copy in both `web/src/messages/id.json` and `en.json` (locale parity script must pass).
- Chips keep `CHIP` / `CHIP_ON`; 56px touch targets; no horizontal scroll at 360px.

## Review Focus

1. Sheet opened between 00.00 and 04.59: every part disabled; "Sekarang" and the manual field still work.
2. Opened at exactly the start of a part (05.00, 18.00): that part is enabled and selects 05.00 / 18.00.
3. A part whose default is still ahead (Sore at 15.40): selects 15.30, never 16.00.
4. Manual time equal to the current minute (16.40 when opened at 16.40:30) is accepted; 16.41 is refused.
5. Re-opening the step after picking a part or a tile shows that part expanded with the picked chip on.

Each line has a test in Task 1 (1–4) or Task 2 (5).

---

### Task 1: Day-part time logic

**Files:**
- Modify: `web/src/lib/backfill.ts` (replace `buildBackfillOptions` and `BLOCKS`; keep `BackfillOption`)
- Test: `scripts/backfill.test.ts` (outside the web tsconfig so `.ts` import extensions don't break `next build`)

**Interfaces:**
- Produces (all exported from `web/src/lib/backfill.ts`):
  - `type DayPartKey = "morning" | "midday" | "afternoon" | "evening"`
  - `interface TimeRange { startHour: number; endHour: number }`
  - `interface DayPart extends TimeRange { key: DayPartKey; defaultHour: number }`
  - `const DAY_PARTS: readonly DayPart[]` — the four parts in the order above
  - `function partOption(part: DayPart, now: Date): BackfillOption | null` — `null` when `part.startHour:00` is after `now`; else `{ key: part.key, kind: "block", date }` where `date` is the default hour today if `<= now`, otherwise the latest half-hour slot `<= now` (it is always `>=` the start).
  - `function rangeSlots(range: TimeRange, now: Date): BackfillOption[]` — half-hour steps from `startHour:00` up to but excluding `endHour:00`, only those `<= now`, ascending; key `slot-H-M`, kind `"slot"`.
  - `function previousRange(range: TimeRange): TimeRange | null` — the range ending at `range.startHour` among `[0–5, 5–11, 11–15, 15–18, 18–24]`; `null` for `startHour === 0`.
  - `function partOf(date: Date): DayPart | null` — the part whose range holds the date's hour; `null` for 00–04.
  - `function manualOption(value: string, now: Date): { ok: true; option: BackfillOption } | { ok: false; reason: "empty" | "future" }` — `value` is the `<input type="time">` value `"HH:MM"`; builds today's date at that minute with seconds 0; `"future"` when it is after `now`; option key `"manual"`, kind `"slot"`.

- [ ] **Step 1: Write the failing tests** in `scripts/backfill.test.ts` with `node:test` + `node:assert/strict`, importing `../web/src/lib/backfill.ts`. Helper `at(h, m, s = 0)` = a local Date today. Tests:
  - `DAY_PARTS` keys/start/end/default equal `morning 5 11 8, midday 11 15 12, afternoon 15 18 16, evening 18 24 19`.
  - `partOption` at 19:40: morning → 08:00, evening → 19:00.
  - `partOption(evening, at(16,40))` → `null`; `partOption(morning, at(4,59))` → `null` (Review Focus 1).
  - `partOption(morning, at(5,0))` → 05:00; `partOption(evening, at(18,0))` → 18:00 (Review Focus 2).
  - `partOption(afternoon, at(15,40))` → 15:30 (Review Focus 3).
  - `rangeSlots(morning, at(19,40))` → 12 slots, first 05:00, last 10:30.
  - `rangeSlots(afternoon, at(16,40))` → `15:00, 15:30, 16:00, 16:30`.
  - `rangeSlots({0,5}, at(19,40))` → 10 slots 00:00…04:30.
  - `previousRange(afternoon)` → `{11,15}`; `previousRange(morning)` → `{0,5}`; `previousRange({0,5})` → `null`.
  - `partOf(at(14,7))` → midday; `partOf(at(3,0))` → `null`; `partOf(at(18,0))` → evening.
  - `manualOption("14:07", at(16,40))` → ok, 14:07:00; `manualOption("16:40", at(16,40,30))` → ok; `manualOption("16:41", at(16,40,30))` → `future` (Review Focus 4); `manualOption("", …)` → `empty`.

- [ ] **Step 2: Run to verify it fails**

Run: `node --test scripts/backfill.test.ts`
Expected: FAIL — `DAY_PARTS` / `partOption` not exported.

- [ ] **Step 3: Implement the interfaces above in `web/src/lib/backfill.ts`.** Update the file header: the PRD's "tap chips only" rule is replaced by parts + manual time (LOG-003, 2026-12-24); "today only, never future" stays. Leave `buildBackfillOptions` in place until Task 2 removes its last caller.

- [ ] **Step 4: Run to verify it passes**

Run: `node --test scripts/backfill.test.ts`
Expected: all tests pass.

- [ ] **Step 5: Commit**

```bash
git add web/src/lib/backfill.ts scripts/backfill.test.ts
git commit -m "feat: day parts and manual time logic for Kapan?"
```

### Task 2: "Kapan?" step UI, copy and docs

**Files:**
- Modify: `web/src/components/ui/sheet-fields.tsx` (`useWhen`, `TimeStep`)
- Modify: `web/src/lib/backfill.ts` (delete `buildBackfillOptions`)
- Modify: `web/src/messages/id.json`, `web/src/messages/en.json` (`logging` namespace)
- Create: `scripts/e2e-time-step.cjs`
- Modify if they break: `scripts/e2e-logging-sheet.cjs`, `scripts/e2e-incident-sheet.cjs`
- Modify: `docs/PRD - CareLog MVP to Production.md` (LOG-003), `docs/design/logging-sheet.md` (time step row), `docs/design/README.md` (new mockup row)

**Interfaces:**
- Consumes: everything Task 1 produces.
- Produces: `TimeStep({ when, onDone, testId })` unchanged signature. Test ids: `${testId}-now`, `${testId}-part-${key}`, `${testId}-slot-${H}-${M}`, `${testId}-earlier`, `${testId}-use-part`, `${testId}-manual`, `${testId}-manual-use`, `${testId}-manual-error`.

Behaviour (from the spec and mockups):
- Order: "Sekarang" chip; "Kira-kira" with the four parts in a 4-column grid (disabled + dimmed when `partOption` is `null`); when a part is expanded: heading `{part} · {first}–{last}` over its `rangeSlots` in 3 columns, then a secondary "Lebih awal ({from}–{to})" button that prepends `previousRange` tiles (repeatable until 00.00, then hidden); "Jam tepat" row with the time input and a "Pakai" button; with a part picked, a primary "Pakai {part} · {time}" button.
- Tapping a part: `setPicked(partOption(...))`, expands it, does not close. Tapping a tile: picks and closes. "Pakai {part}" closes. "Sekarang" picks `undefined` and closes.
- Manual: "Pakai" disabled while empty; on `future` shows the error and keeps the step open; on ok picks and closes. Time row then shows the exact clock.
- On opening, the expanded part is `partOf(picked.date)` when something is picked (Review Focus 5).
- `useWhen` label for a part stays `timeBlock` ("Pagi · 08.00"); slots and manual show the clock only.

Copy (`logging.*`), id / en:
- `backfillBlocks.evening`: "Malam" / "Evening"
- `timePartRange`: "{part} · {from}–{to}" (same both)
- `timeEarlierRange`: "Lebih awal ({from}–{to})" / "Earlier ({from}–{to})"
- `timeUsePart`: "Pakai {part} · {time}" / "Use {part} · {time}"
- `timeManualInput` (aria-label): "Jam dan menit" / "Hour and minute"
- `timeManualUse`: "Pakai" / "Use"
- `timeManualFuture`: "Jam {time} belum lewat. Pilih jam sebelum {now}." / "{time} hasn't happened yet. Pick a time before {now}."
- Remove `timeEarlier` from both files (no longer used).

- [ ] **Step 1: Write the failing e2e** `scripts/e2e-time-step.cjs` (pattern of `e2e-logging-sheet.cjs`: `signIn`, `sql`, 360×780, `check()` list, exit 1 on any FAIL). Use `page.clock.setFixedTime(today 16:40 local)` before `goto` for the UI checks; open the logging sheet from a tile, tap the time row:
  - four part chips; `part-evening` is disabled; no slot tiles shown before a part is tapped.
  - tap `part-afternoon`: it is `aria-pressed=true`, step still open, tiles exactly `15.00 15.30 16.00 16.30`, `slot-16-0` pressed, `use-part` reads "Pakai Sore · 16.00".
  - tap `earlier`: tiles now start at `11.00`; tap `slot-15-30`: step closes, time row shows "15.30".
  - reopen the step: `part-afternoon` expanded and `slot-15-30` pressed (Review Focus 5).
  - tap `part-morning` then `use-part`: row shows "Pagi · 08.00".
  - manual "17:15" + `manual-use`: `manual-error` reads "Jam 17.15 belum lewat. Pilih jam sebelum 16.40."; step still open.
  - manual "14:07" + `manual-use`: row shows "14.07".
  - incident sheet: the same step opens with the four part chips (shared component).
  - every button ≥ 56px tall, no horizontal scroll, no page errors.
  - Save path in a second context with the real clock: manual = real now minus 2 minutes (skip with a printed note if real now is before 00.02); save; the stored `occurred_at` (via `sql`) matches that minute.
- [ ] **Step 2: Run it to verify it fails**

Run: `/tmp/carelog-step4/e2e.sh scripts/e2e-time-step.cjs` (after rebuilding the web on 3200)
Expected: FAIL on the part chips / Malam checks.

- [ ] **Step 3: Implement `TimeStep` and the `useWhen` label** per the behaviour above; delete `buildBackfillOptions`; add the copy in both locales.

- [ ] **Step 4: Verify**

Run: `node --test scripts/backfill.test.ts`, `cd web && npx -y pnpm@11.22.0 lint && API_PROXY_TARGET=http://localhost:8081 npx -y pnpm@11.22.0 build`, `python3 scripts/check-locale-parity.py`, restart web, then `/tmp/carelog-step4/e2e.sh scripts/e2e-time-step.cjs`, `…/e2e-logging-sheet.cjs`, `…/e2e-incident-sheet.cjs`.
Expected: all pass (fix the two older scripts only where they relied on the old step, e.g. "Lebih awal" or the 6-slot list).

- [ ] **Step 5: Docs.** PRD LOG-003 criterion (2)–(3): replace "No time-picker wheel — tap chips only" with the parts (ranges and defaults above), half-hour tiles per part, "Lebih awal", and a manual hour:minute field; today only, never future. `docs/design/logging-sheet.md` time-step row: same, pointing at `time-picker-mockups`. `docs/design/README.md`: add a row for `time-picker-mockups`.

- [ ] **Step 6: Commit**

```bash
git add web/src scripts docs
git commit -m "feat: parts of the day and a manual time in Kapan?"
```

Then `go test ./...` (untouched Go, but the project rule requires it) and open the PR to `development`.
