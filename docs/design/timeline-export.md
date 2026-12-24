# Unduh Linimasa sebagai PDF (`components/ui/TimelineExportSheet.tsx`)

- **Status:** mockups approved 2026-12-24; built 2026-12-24 (`scripts/e2e-timeline-export.cjs`).
- **Mockups:** [timeline-export-mockups/timeline-export.html](timeline-export-mockups/timeline-export.html)
  (screens 1–6 light and dark; screen 7 is a real page from the server).
- **PRD:** RPT-008. **Spec:** `docs/superpowers/specs/2026-12-24-timeline-pdf-export-design.md`.
- **Roles:** owner only. Caregivers and viewers never see the button; the API answers 403.
- **Plans:** Starter and Pro (`PLAN_LIMITS[plan].timelineExport`). Free sees the button and a locked card.

## 1. Layout at 360px

| # | Block | Content |
|---|---|---|
| 1 | Trigger | Secondary button "Unduh PDF" (download icon, 48px) at the right of the day's summary line ("6 catatan · terakhir 09.40"). On an empty or gated day it gets its own right-aligned row. |
| 2 | Sheet header | "Unduh Linimasa", subtitle the recipient's name, close button. |
| 3 | Range | Dari and Sampai date inputs side by side, default the last 7 days ending today (workspace day). |
| 4 | Hint / error | "Paling banyak 31 hari per file." muted; replaced by the error in red with an alert icon. |
| 5 | Contents note | "Berisi semua catatan, insiden dan shift per hari. Foto tidak ikut. CareLog tidak menyimpan salinan file ini." |
| 6 | Footer | Primary "Unduh PDF". While the file is built: spinner and "Menyiapkan PDF…", disabled, sheet not dismissable. |

## 2. States

| State | Behaviour |
|---|---|
| Range over 31 days | "Paling banyak 31 hari per file." under the fields, Sampai outlined red, no request. |
| Before the plan's window | "Paling lama {days} hari ke belakang di Paket Starter.", Dari outlined red. |
| Sampai after today / Dari after Sampai | "Tanggal tidak boleh setelah hari ini." / "Tanggal mulai tidak boleh setelah tanggal akhir." |
| Success | The browser downloads `linimasa-<name>-<from>_<to>.pdf`; the sheet closes. |
| Server error | Toast "PDF belum bisa dibuat. Coba lagi."; a server validation error maps back to the field. |
| Free | Locked card "Unduh Linimasa ada di Paket Starter", body and "Ganti paket di Pengaturan.", no footer button. |

## 3. The PDF

A4 portrait, always light, Inter embedded. Page 1 header: "Linimasa: {name}", "{from} – {to} · dibuat
{today}", workspace name. Per day: "Senin, 1 Des 2026", the count line, then the same groups as the
Linimasa (`web/src/lib/timeline.ts`). Each row: time, category colour dot, title, "{first name} ·
{role}", then details (dose and status, measurement, ×count, note, "{n} foto"). Incidents in red with
action taken. Days without records: "Tidak ada catatan". Footer "Hal. {n} dari {total}". Labels come
from the same message keys as the web (`internal/pdf/timelinepdf/weblabels.go`, checked by
`TestLabelsMatchWebMessages`).
