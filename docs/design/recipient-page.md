# Recipient page (`/recipients/[id]`)

- **Status:** Linimasa built 2026-12-03 (§8); Profil built 2026-12-04 (§9); Tugas built 2026-12-04 (§10). Timeline variant B approved 2026-11-25 (vertical rail, chronological, grouped Pagi /
  Siang / Sore, incidents inline). Variant A (cards, newest first, incidents pinned on top) was not
  chosen. The Profil and Tugas tabs and the state artboards were approved 2026-11-27.
- **Canvas page:** "4 · Halaman penerima".
- **Roles:** owner (manage), caregiver (log, read profile), viewer (read only).
- **Builds on:** DESIGN.md §8.15 (tabs), §8.4 (entries), §2.4 (contributors), §2.3 (severity).
  This spec replaces §8.4's entry-card layout for the timeline and §8.4's shift card (shifts are
  off in phase 1).

## 1. Frame (all tabs)

| Block | Content |
|---|---|
| App bar | Plain surface, 56px back arrow (to where the user came from, default Beranda), recipient's display name (20/600). |
| Tabs | Segmented control under the app bar, 16px gutter: Linimasa · Profil · Tugas. Links with `?tab=`, active = raised surface + 600 weight + `aria-current="page"` (unchanged from §8.15). |
| Action bar | Fixed bottom bar for owner and caregiver: primary "Catat kegiatan" (flex 2, opens LoggingSheet on the category picker) + danger "Insiden" (flex 1, opens IncidentSheet). It replaces the bottom tab bar on this page. Viewers get the normal bottom tab bar instead. |

## 2. Linimasa tab at 360px

| # | Block | Content |
|---|---|---|
| 1 | Instructions | One `banner standing`: "Instruksi tetap" + text, then "**Hari ini:** {daily note}" when there is one. Caregivers and viewers only (owners edit them on Profil). Hidden when both are empty. |
| 2 | Date nav | Card with 56px ‹ and › icon buttons and a centre button: "Hari ini" / weekday + date (or the date + "kemarin" / "{n} hari lalu"). Centre opens a calendar popover. › is disabled on today; ‹ is disabled at the plan's history limit. |
| 3 | Back to today | "Kembali ke hari ini" link, only on past dates. |
| 4 | Contributor chips | Filter chips (48px, pill): "Semua" + one per person who logged that day, with a 10px dot in their contributor colour. Inverted when selected. Only when > 1 person logged. Horizontal scroll with fade edge. `?contributor=`. |
| 5 | Day summary | Muted line: "{n} catatan · {n} insiden · terakhir {time}". With a filter: "Hanya catatan {name} · {n} dari {total}". |
| 6 | Timeline | Groups "PAGI" (before 11.00), "SIANG" (11.00–15.00), "SORE" (15.00–18.00), "MALAM" (after 18.00), 14px uppercase muted labels; empty groups are skipped. Oldest first within the day. Each item: 48px right-aligned time (tabular), 40px `CategoryIcon` sitting on a 2px rail, then title (600), detail (muted), photo thumbnails (56px), and the contributor line in their ink colour: "Anda", "{Name} · Pengasuh", "{Name} · Pengelola". |
| 7 | Incidents | Inline at their time. The circle uses the severity soft fill with a 2px severity ring; the content sits in a card with a 2px severity border: "Insiden · {level} · {type}", description, contributor + "belum dikonfirmasi". Owners get a "Konfirmasi" button in the card. Emergency uses the solid style. |
| 8 | Day summary entry point | Ghost button "Lupa mencatat? Isi ringkasan akhir hari" after the timeline (owner and caregiver). |

Tapping an item opens a detail sheet (all photos, full note, time, who; "Ubah" / "Hapus" for the
person who logged it). The 60-second auto-refresh adds new items with the brief accent-soft fade
(DESIGN.md §6), no layout animation.

## 3. Profil tab

**Owner**

1. Profile card: 64px initial avatar, full name (20/600, wraps), "{care type} · {age}", a 2×2 grid
   of facts (birth date, gender, weight, height; skipped when empty), "Yang dicatat" as category
   badges in their colours, secondary "Ubah profil" (EditRecipientSheet).
2. "Instruksi untuk pengasuh": two read cards, "Instruksi tetap" (pin icon) and "Catatan hari ini"
   (clock icon, "Belum ada. Hilang sendiri besok." when empty), each with a ghost "Ubah" / "Tambah"
   that opens a sheet editor. Replaces today's always-open textareas.
3. "Yang merawat {name} ({n})": member rows (48px avatar; owner teal, caregivers kunyit; name
   wraps; role + "sejak {date}"), a 56px remove button per caregiver ("Cabut akses {name} dari
   {recipient}", alert-dialog confirm, DESIGN.md §8.6), then secondary "Tugaskan pengasuh"
   (sheet with the workspace's unassigned caregivers).

**Caregiver / viewer:** the same profile card without "Ubah profil", plus the muted line "Hanya
pengelola yang bisa mengubah profil."; the care-team list without controls, the signed-in person
shown as "Anda ({name})". No instruction section (they read it on Linimasa).

## 4. Tugas tab

- Owner: secondary "Tambah tugas" (sheet). Caregiver: no add button.
- "Belum selesai ({n})": task rows (DESIGN-wide task row: 56px circle, title, "{due} · {assignee}",
  status tag: Terlambat / Sedang dikerjakan / none). Overdue first, then by due time. Circle tap
  advances status; row tap opens the task sheet.
- "Selesai minggu ini ({n})": collapsed row that expands in place.
- Empty: "Belum ada tugas." with "Tambah tugas" for owners.

## 5. States

| State | What shows |
|---|---|
| Loading | App bar title skeleton, real tabs, skeletons for the banner, date nav, three chips and three timeline rows. `role="status"`. |
| No entries | Card with notebook icon, "Belum ada catatan hari ini.", "Ketuk **Catat kegiatan** di bawah untuk mulai. Lupa mencatat dari pagi? Pakai ringkasan akhir hari.", ghost "Isi ringkasan akhir hari". Past date: "Tidak ada catatan pada tanggal ini." without the summary button. |
| Filter with no entries | "{Name} tidak mencatat apa pun pada tanggal ini." + "Tampilkan semua". |
| History limit (Free plan) | ‹ disabled. Card: "Riwayat lama perlu paket berbayar", "Paket Gratis menampilkan 7 hari terakhir (sejak {date}). Upgrade untuk melihat seluruh riwayat perawatan.", secondary "Lihat paket" (owner only), "Kembali ke hari ini". |
| Not found / no access | Back arrow only, bottom tab bar. Card: 96px person icon, "Profil ini tidak bisa dibuka", "Profil sudah diarsipkan, atau Anda tidak lagi ditugaskan merawatnya. Tanyakan ke pengelola kalau ini keliru.", primary "Kembali ke Beranda". |
| Load failed | Alert card: "Linimasa belum bisa dimuat. Periksa internet Anda, lalu coba lagi." + "Coba lagi". |
| Viewer | Info banner "Anda **Pemantau**: bisa melihat, tidak menambah catatan."; no action bar, no summary button. |
| Dark mode | Tokens per DESIGN.md §2.5; the rail uses `--color-border`. |

## 6. ≥ 768px

App bar holds "Catat kegiatan" and "Insiden" on the right (no fixed bottom bar). Two columns: a
320px left column (compact profile card with "Lihat profil lengkap", the instruction banner, a
tasks summary card "Tugas ({n}) · {k} terlambat · Buka Tugas") and the timeline on the right with
the date nav, chips and summary line.

## 7. Changes from today's code

1. Timeline becomes the grouped rail (new `TimelineList` layout); incidents move inline; remove
   the pinned incident list and the shift-card block.
2. DateNav: icon buttons (56px) and a centre date button; no "Sebelumnya" / "Berikutnya" text.
3. Instruction banner merges standing + daily for caregivers and viewers.
4. Day summary line and the "Lupa mencatat?" entry point (moves `DaySummaryTrigger` out of the
   heading row).
5. Profil: instructions as read cards + sheet editors; care-team rows with join date.
6. Tugas: "Selesai minggu ini" collapsed group.
7. Not-found and load-error states get actions (Kembali ke Beranda / Coba lagi).
8. Section headings at 600 weight.

## 8. Decisions (2026-12-03, Linimasa implementation)

Page 4 ships as three PRs: Linimasa (this one, with the page frame and states), then Profil, then
Tugas, each with its own mockup.

- **Group boundaries:** Pagi before 11.00, Siang 11.00–15.00, Sore 15.00–18.00, Malam after
  18.00 (and before 04.00), the same split as the Hari Ini greeting (`lib/today.ts`). A group
  starts whenever the period changes, so a 01.00 entry opens the day as "Malam".
- **Shifts are back on the rail** (shifts were re-enabled with the Hari Ini shift row): owners see
  "Mulai bertugas" and "Selesai bertugas" (with the handoff note) at their times. This replaces
  the shift-card block.
- **Entry sheet with Ubah / Hapus:** new author-only API, `PATCH` and `DELETE
  /recipients/{id}/entries/{entryID}`. Only the person who logged the entry, only on the day it
  was logged (409 otherwise); a day-end summary entry can be deleted but not edited. Ubah opens
  the LoggingSheet pre-filled; the category and photos stay as logged. Hapus asks in the sheet
  first.
- **Not found and no access** (403) share the "Profil ini tidak bisa dibuka" state.
- **Contributor colours** follow DESIGN.md §2.4 (owner lavender, caregivers c1–c5 by join order)
  on the chips (10px dot, inverted when selected) and the contributor lines.
- **Action bar** labels: "Catat kegiatan" and "Insiden". Viewers get the bottom tab bar.
- **Hari Ini "Catatan hari ini"** uses the same rail for its latest three entries, so entries
  open the same sheet there.
- Group labels are 16px (the app's minimum), not 14px.
- **Not in this PR:** the ≥ 768px two-column layout (§6) and the 60-second auto-refresh fade.

## 9. Decisions (2026-12-04, Profil implementation)

- **Profile card:** the full name (wraps), "{care type} · {age}", the 2×2 facts (birth date,
  gender, weight, height; empty ones skipped), "Yang dicatat" badges in the category colours,
  "Ubah profil" for owners or "Hanya pengelola yang bisa mengubah profil." for everyone else.
- **Instructions (owner):** two read cards, each edited in its own sheet ("Simpan instruksi";
  "Hapus instruksi" / "Hapus catatan" saves it empty). Today's note uses the server's (UTC) day,
  the day the notes list reads back. Caregivers and viewers read both on the Linimasa banner.
- **Care team:** owners plus everyone assigned, avatars in their contributor colour (owner
  lavender, others c1–c5 by join order, as on the Linimasa), "{role} · sejak {date}" (owners:
  joined the workspace; others: assigned). The signed-in person reads "Anda ({name})".
  "Tugaskan pengasuh" lists active caregivers not yet assigned, pick one and confirm; with none
  left it points to Tim. Revoking asks in a sheet (Batal focused, Cabut akses on the right).
- `ParentNotes` and `AssignmentManager` are replaced by `InstructionCards` and `CareTeam`.

## 10. Decisions (2026-12-04, Tugas implementation)

- **Circle:** marks the task done at once with an "Urungkan" toast that reopens it, like the
  Hari Ini tasks (user choice). "Mulai kerjakan" (in progress), "Buka lagi", Ubah and Hapus live
  in the task sheet that a row tap opens. Only the assignee or an owner gets the circle; other
  people's tasks show a dashed marker.
- **"Selesai minggu ini":** tasks completed in the last seven workspace days, newest first,
  "Selesai {day} · {who}".
- **Form sheet:** title, assignee chips (the people with access + "Belum ada"), "Kapan" chips
  (Hari ini / Besok / Pilih tanggal), optional time and details.
- Due labels and the overdue rule are shared with Hari Ini (`lib/tasks.ts`).
- `RecipientTasks` replaces `TaskManager`.
- The API client now treats a 204 response (task delete) as success instead of failing to
  parse an empty body.
