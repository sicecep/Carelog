# Health records, step 1 (`/recipients/[id]?tab=health`)

- **Status:** Approved 2026-12-17 ([mockups](health-mockups/index.html), screens 1, 2, 6 and 7).
  Step 1 builds the Kesehatan tab, the health card and the vaccine history. Medication, doctor
  visits, charts and the doctor summary (mockups 3–5 and 8–11) come in later steps.
- **Roles:** owner (read and edit), assigned caregiver (read only), viewer (no tab).
- **Builds on:** [recipient-page.md](recipient-page.md) §1 (frame and tabs), DESIGN.md §8.5
  (bottom sheet), §8.3 (option chips), §2.3 (severity tones).
- **Data:** PRD §6.12, RFC §21. Vaccines are notes only: no schedule, due dates or reminders.

## 1. Tabs

Linimasa · Profil · Tugas · **Kesehatan** (en "Health"), `?tab=health`. Segments size to their
text (`flex-auto`, 4px side padding) so all four fit at 360px. Viewers do not get the tab, and
`?tab=health` shows Linimasa for them.

## 2. Kesehatan tab (mockup 1)

The overview is fetched only when this tab is open.

| # | Block | Content |
|---|---|---|
| 1 | Allergy banner | See the table below. |
| 2 | Rows | One card, rows 72px tall: 44px icon tile, title (600), muted detail, chevron. "Kartu kesehatan" / "Alergi, kontak darurat, BPJS" → `/health/card`. "Riwayat vaksin" / "{n} catatan" or "Belum ada catatan" → `/health/vaccines`. |

| `allergy_status` | Banner |
|---|---|
| `listed` | Error tone with `TriangleAlert`: "**Alergi: {names}**", then the reactions. |
| `none` | Neutral surface: "Tidak ada alergi yang diketahui". |
| `unknown` or no card | Warning tone: "Alergi belum diisi". |
| Load failed | `role="alert"` card: "Data kesehatan belum bisa dimuat. Jangan anggap tidak ada alergi." + "Coba lagi". Never an empty or "none" state. |

## 3. Kartu kesehatan (mockup 2, `/recipients/[id]/health/card`)

App bar "Kartu kesehatan" with a back arrow to the Kesehatan tab.

| # | Block | Content |
|---|---|---|
| 1 | Allergies | Same tones as §2. Listed: each "{name}: {reaction}". |
| 2 | Kontak darurat | Card. Each contact: 44px phone tile, name (600), "{relation} · {phone}", "Telepon" pill (`tel:` link, 56px target). Doctor last: "{name}", "{place} · {phone}". No contact: "Belum diisi", and for a caregiver "Telepon pengelola ({name})" when the owner has a phone. |
| 3 | Details | Card with label/value pairs: Kondisi, Golongan darah ("O, rhesus positif"), Nomor BPJS, Asuransi lain, Catatan lain. Empty values read "Belum diisi". |
| 4 | Insurance numbers | "•••• 0123" with a "Tampilkan" button (eye icon) until tapped; fully hidden when 4 characters or fewer. |
| 5 | Footer line | "Diperbarui {date}". Caregiver: "Ada yang keliru? Beri tahu pengelola." Owner: "Ubah kartu" primary button. |
| — | No card yet | Owner: "Kartu kesehatan belum diisi." + "Isi kartu". Caregiver: the same text plus the owner phone link. |
| — | Load failed | §2 load error. |

### 3.1 Edit sheet ("Ubah kartu kesehatan")

One scrolling sheet, "Simpan" pinned in the footer, `preventDismiss` while there are changes.

1. **Alergi**: three chips first: "Belum diisi", "Tidak ada yang diketahui", "Ada alergi". "Ada
   alergi" shows rows of name + reaction with "Tambah alergi" and a remove button per row.
2. **Kondisi**: rows of one text field, "Tambah kondisi".
3. **Golongan darah**: chips A, B, AB, O (tap again to clear), then Rhesus chips "Positif",
   "Negatif", enabled once a blood type is set.
4. **Kontak darurat**: up to 3 rows of name, relation, phone (`type="tel"`), "Tambah kontak".
5. **Dokter**: name, place, phone.
6. **Asuransi**: Nomor BPJS, nama asuransi lain, nomor asuransi lain.
7. **Catatan lain**: textarea.

Errors sit under their field; a summary alert at the top counts them. On 409
`health_card_changed` the typed input stays and an alert says: "Kartu ini baru saja diubah dari
perangkat lain. Muat ulang sebelum menyimpan." with "Muat ulang" (discards the draft after a
confirm step).

### 3.2 Consent step

Shown inside the sheet before the form while `consent_required`:

> **Sebelum menyimpan data kesehatan**
> Data ini hanya untuk membantu perawatan {name}. Pengelola bisa mengubahnya, dan pengasuh yang
> ditugaskan bisa membacanya. Anda bisa mengubah atau menghapusnya kapan saja.
> ☐ Saya berhak mengisi data kesehatan {name} dan setuju CareLog menyimpannya.
> [Setuju dan lanjut], disabled until the box is ticked.

### 3.3 In the incident sheet

When severity is High or Emergency, the details step shows "Lihat kartu kesehatan". It opens
as a step inside the same sheet (compact view: allergies, conditions, blood type and contacts)
with "Kembali ke laporan", which returns with everything typed still there. A load failure uses
the §2 wording and never blocks sending the report.

## 4. Riwayat vaksin (mockup 6, `/recipients/[id]/health/vaccines`)

| # | Block | Content |
|---|---|---|
| 1 | Intro | Muted: "Catatan vaksin {name} yang sudah diberikan." |
| 2 | List | One card, newest first. Row: 44px syringe tile, "{name} · {dose label}" (600), "{date} · {place}", note (muted). Dates show their own precision: "14 Sep 2026", "Mar 2026", "2024". Owner rows are buttons that open the edit sheet; caregiver rows are not. |
| 3 | Empty | "Belum ada catatan vaksin." Owner also: "Catat vaksin yang sudah diberikan, termasuk yang lama." |
| 4 | Action | Owner: "Tambah catatan vaksin" primary button at the bottom. |

### 4.1 Vaccine sheet (mockup 7, without the photo button)

Title "Catatan vaksin". Fields: **Nama vaksin** (required) with suggestion chips BCG, Polio, DPT,
MR, PCV, Influenza, Hepatitis B, COVID-19 that fill it; **Kapan diberikan?** chips "Tanggal",
"Bulan", "Tahun saja" switching between `<input type="date">`, month + year selects, and a year
select (years from the birth year, or 100 years back, to this year; never `<input
type="month">`); **Dosis** (boleh kosong); **Tempat** (boleh kosong); **Catatan** (boleh kosong).
"Simpan catatan" in the footer. The consent step (§3.2) comes first when needed.

Editing adds "Hapus catatan" under the form. It opens a confirm step "Hapus catatan vaksin
{name}?" with "Batal" (focused) and "Hapus".

## 5. Step 3: doctor visits and health photos (mockups 16–22)

Approved 2026-12-23 without changes ([step3.html](health-mockups/step3.html),
[step3-screens.png](health-mockups/step3-screens.png)). PRD §6.12 HRC-003 (6) and HRC-004.

| # | Screen | Rules |
|---|---|---|
| 16 | Kunjungan dokter (`/recipients/[id]/health/visits`, owner only) | Next check-up card ("Kontrol berikutnya", date) when there is one. Visit cards newest first: date (muted), reason (heading), doctor or clinic, "Kata dokter". A 72px thumbnail strip: a thumbnail opens the viewer (19); the rest of the card opens the edit sheet (18). Footer: lock icon + "Hanya pengelola yang bisa melihat ini." and "Tambah kunjungan". |
| 17 | Tambah kunjungan sheet | Tanggal and Alasan required; Dokter atau klinik, Kata dokter, Saran and "Kontrol berikutnya (boleh kosong)" optional. Photos ("Foto resep atau hasil lab", counter "{n} dari 10") can be picked before saving; they upload once the visit exists. "Simpan kunjungan". |
| 18 | Ubah kunjungan | Same sheet; saved photos each carry a remove button with a 48px target. "Simpan perubahan", then "Hapus kunjungan" → "Hapus kunjungan ini?" "Kunjungan {date} dan {n} fotonya akan dihapus. Ini tidak bisa dibatalkan." with "Batal" focused. |
| 19 | Photo viewer | Full screen, "Tutup" and "{i} dari {n}". Owner only: "Hapus foto" → "Hapus foto ini?" with "Batal" focused. |
| 20 | Upload states | Uploading tile with a spinner; a failed tile plus "1 foto gagal diunggah." and "Coba lagi"; at the limit the add button is disabled and reads "Maksimal 10 foto" (vaccines: 5); an expired link reloads the page once, then the tile reads "Foto belum bisa dibuka" with "Coba lagi". |
| 21 | Vaccines | The vaccine sheet (§4.1) gains "Foto buku KIA" ("{n} dari 5") and "Tambah foto buku KIA". Rows with photos show a 56px thumbnail; caregivers see and open photos but cannot add or remove them. |
| 22 | Bell | "Besok ada jadwal kontrol untuk {name}." Opens Kunjungan dokter. Owners only. |
