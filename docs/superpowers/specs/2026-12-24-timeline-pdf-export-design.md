# Timeline PDF export (Unduh Linimasa sebagai PDF): design

- **Status:** draft 2026-12-24, waiting for approval
- **PRD:** §7 "PDF export of care history" (P2, paid). This design pulls it forward.
- **Related:** HRC-006 doctor summary (print page, same plan gate), `EnforceHistoryAccess` (RPT-003)

## 1. Intent

An owner wants to send family members a record of the care a recipient got over a
period. They choose a date range, download a real PDF file and share it, usually
over WhatsApp. The family reads it the same way they would scroll the Linimasa.

**Success:** an owner on a cheap Android phone gets a file in the Downloads folder in
under ~5 seconds for a 31-day range. The file opens in any PDF viewer and reads like
the Linimasa, day by day.

## 2. Goals, non-goals, anti-goals

**Goals**
- Pick a date range and get a downloadable `.pdf` (a file, not a print dialog).
- Full detail: every entry for every day (decided: option A, not a daily-count recap).
- Owner only, and only on the Starter and Pro plans.

**Non-goals**
- Photos inside the PDF.
- Scheduled or emailed exports. Sharing straight from the app to WhatsApp (the OS
  share sheet handles the downloaded file).
- Health records (cards, medications, visits). Those go in the HRC-006 doctor summary.
- Weekly aggregates or charts.

**Anti-goals** (fails even if it technically works)
- Leaks data the caller could not see on screen: days outside the plan's history
  window, another workspace's recipient, or access by a non-owner.
- CareLog keeps a copy of the file, or logs its contents or PII.
- The family can't read it: wrong dates around midnight, raw enum keys, broken
  Indonesian characters.

## 3. Constraints

- Go API + Next.js; dependencies are added only with approval. `go-pdf/fpdf` was
  approved 2026-12-24 as part of choosing approach 1.
- Production runs on a small Tencent VPS, so no headless Chrome.
- The timeline API is per day today (`GET /recipients/{id}/timeline?date=`).
- Plan limits (`internal/domain/constants.go`): history is 7 days on Free, 90 on
  Starter and unlimited on Pro. Dates are workspace-timezone days (`EnforceHistoryAccess`).
- UI changes need 360px mockups approved before code (team rule). Category colours,
  labels and grouping follow `docs/design/brand-v2.md`, `timeline.ts` and `summary-sheet.md`.
- `sqlc` generates the store, so any new SQL goes in queries, never in the generated code.

## 4. Approaches

| # | Approach | Trade-off | Outcome |
|---|---|---|---|
| 1 | **Server-side PDF in Go** with `go-pdf/fpdf`, streamed as a download | Reliable on cheap phones, with access rules in one place next to the existing queries and a small pure-Go dependency. Layout lives in Go code, and fonts have to ship with the binary. | **Picked** |
| 2 | Browser-side PDF with `@react-pdf/renderer` | Layout in React, but adds hundreds of KB to the bundle, and 30–40 pages can stall low-end phones. | Rejected |
| 3 | Print page + "Simpan sebagai PDF" (the HRC-006 pattern) | No dependency, but it isn't a real download: mobile print dialogs confuse non-technical users. | Rejected: doesn't meet "bisa di-download" |
| – | Headless Chrome on the server | Too heavy for the VPS. | Dropped |

## 5. Decided

1. **Who:** owner only. Caregivers and viewers don't see the button, and the API
   returns 403 to them.
2. **Plans:** Starter and Pro. On Free the entry point shows a locked card,
   "Unduh Linimasa ada di Paket Starter", following the HRC-006 Free-plan card. The
   API returns the existing upgrade-required error.
3. **Range:** the owner picks Dari and Sampai. Every day in the range has to pass
   `EnforceHistoryAccess`, which in practice limits Starter to 90 days back.
4. **Content (option A, full detail),** per day in date order:
   - a day heading ("Senin, 1 Des 2026") and the same count line the timeline shows
     ("12 catatan · 2 dari ringkasan · 1 insiden");
   - the entries grouped Pagi / Siang / Sore / Malam and "Ringkasan akhir hari ·
     {time}", using the same grouping as `web/src/lib/timeline.ts` (`groupTimeline`,
     `summaryRows`), reimplemented in Go;
   - each entry shows its time, category and option label, note text and who logged it;
   - incidents are written out in full, and shift check-in/out cards are included
     because they show on the timeline (RPT-004).
5. **Delivery:** `GET /api/v1/recipients/{recipientID}/timeline/export?from=YYYY-MM-DD&to=YYYY-MM-DD`
   returns `Content-Type: application/pdf` and
   `Content-Disposition: attachment; filename="linimasa-<recipient-slug>-<from>_<to>.pdf"`.
   The PDF is built in memory and streamed; nothing is stored.

## 6. My calls (correct any of these)

- **Maximum 31 days per file.** Full detail for 90 days could run past 100 pages and
  be too heavy for WhatsApp. If the range is too long, the message under Sampai reads
  "Paling banyak 31 hari per file."
- **No photos.** An entry with photos shows the text "1 foto" (fpdf core fonts can't
  draw emoji).
- **Empty days stay in** with "Tidak ada catatan", so the family doesn't think data
  is missing.
- **Header** on page 1: "Linimasa: {recipient name}", the period, "dibuat {date}" and
  the workspace name. Page numbers "Hal. 2 dari 9" in the footer.
- **Paper** is A4, light, with Inter TTF embedded (UTF-8). Category colour appears as
  a small dot only, so the file still reads printed in black and white.
- **Language:** the owner's locale (ID/EN). Labels come from the same keys the web
  uses. The Go side needs its own label table generated or copied from
  `web/src/messages/*.json` (see §8).
- **Default range** in the form: the last 7 days, ending today.
- **Entry point:** an "Unduh PDF" action on the recipient's Linimasa tab (owner
  only). It opens a bottom sheet with Dari, Sampai and "Unduh PDF". The exact
  placement is shown in the mockups.
- **Rate limit:** use the existing per-user limiter, because this endpoint is
  heavier than a JSON read.
- **Logging:** log the recipient ID, day count, page count and duration. Never log
  names or note text.

## 7. Work outline

1. **API:** sqlc query for timeline entries, incidents and shifts over a date range
   for one recipient. Service `TimelineExport(ctx, actor, from, to)` checks the
   owner, the plan, the 31-day cap and the history window per day, then assembles
   the days. A PDF renderer package (`internal/pdf/timeline`) turns the days into
   bytes. Handler, route and registered-route test. Table-driven tests for access,
   range validation and day grouping, plus a smoke test that the output starts with
   `%PDF` and has the expected page count.
2. **Mockups** (360px, light and dark): the bottom sheet, the error states (range
   too long, outside history) and the Free locked card, plus an A4 sample page. Get
   these approved before any web code.
3. **Web:** the entry action and sheet. The download triggers a navigation or link
   to the export URL so the browser handles the file. e2e script
   `scripts/e2e-timeline-export.cjs`.
4. **Docs:** PRD (pull the item from P2 to a numbered requirement), RFC route table,
   and `docs/design/` page.

## 8. Left to the builder

- How the Go side gets localized labels (a generated table from the messages JSON,
  or a small hand-kept map with a test that checks it against the JSON keys).
- How the browser download authenticates: the session cookie on a same-origin link,
  or a Next.js route handler that proxies the stream. Use whatever the app does for
  other authenticated non-JSON responses, if anything exists.
- The exact PDF typography within the brand (sizes and spacing), as long as it
  matches the approved A4 mockup.
- This ships on its own branch off `development` (`agent/timeline-pdf-export`), not
  stacked on the health-charts branch.
