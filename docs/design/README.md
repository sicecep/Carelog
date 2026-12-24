# CareLog page designs

Per-page UI/UX specs that implementation PRs follow. `DESIGN.md` stays the source for tokens and
shared components; these files say how each page uses them.

- Brand: brand v2, approved 2026-11-27. Tokens, type, shape and icons are in `DESIGN.md`; the decision record is [brand-v2.md](brand-v2.md).
- Mockups: the "CareLog — Desain per halaman" design canvas on claude.ai (one canvas page per app
  page, 360px first). Ask the design owner for access; it is private until shared.
- A spec is written only after the user approves the page's mockup. Each records the date and
  the chosen variant.

## Product decisions that apply to every page

| Date | Decision |
|---|---|
| 2026-11-25 | **Shifts are disabled for phase 1.** No shift card, no Mulai/Akhiri Shift, no "not checked in" nudge, no handoff prompt. `/shifts` and the shift API stay in the code but are not reachable from the UI. |
| 2026-11-27 | **Brand v2 for every page.** Warm cream, forest, sage, terracotta and lavender, Plus Jakarta Sans + Inter, softer radii and shadows. Replaces teal, kunyit and Geist. Tokens in [brand-v2.md](brand-v2.md); approved page layouts stay as they are. |
| 2026-11-25 | **One recipient, several carers.** A recipient can be cared for by more than one caregiver, and the owner may log too. Every entry shows who logged it: "Anda", "{Name} · Pengasuh" or "{Name} · Pengelola", in that person's contributor colour (DESIGN.md §2.4). |

## Pages

| # | Page | Route | Status | Spec |
|---|---|---|---|---|
| 1 | Hari Ini (caregiver / viewer) | `/dashboard` | Approved 2026-11-25 (variant A); v2 restyle approved 2026-11-27; built 2026-11-28 | [hari-ini-pengasuh.md](hari-ini-pengasuh.md) |
| 2 | LoggingSheet | sheet | Approved 2026-11-25 (variant B); v2 restyle approved 2026-11-27; built 2026-12-03 | [logging-sheet.md](logging-sheet.md) |
| 3 | IncidentSheet | sheet | Approved 2026-11-25 (variant A); built 2026-12-03 | [incident-sheet.md](incident-sheet.md) |
| 4 | Recipient detail (Linimasa / Profil / Tugas) | `/recipients/[id]` | Approved 2026-11-25 (timeline variant B); tabs and states approved 2026-11-27; Linimasa built 2026-12-03, Profil and Tugas 2026-12-04 | [recipient-page.md](recipient-page.md) |
| 5 | SummarySheet | sheet | Approved 2026-11-26 (variant B); API change, note, ×2 and after-midnight decided 2026-11-27; built 2026-12-04 | [summary-sheet.md](summary-sheet.md) |
| 6 | Hari Ini (owner) | `/dashboard` | Approved 2026-11-27; built 2026-11-28 | [hari-ini-pengelola.md](hari-ini-pengelola.md) |
| 7 | Terawat list | `/recipients` | Approved 2026-11-27 (variant A); built 2026-12-06 | [terawat.md](terawat.md) |
| 8 | Tim | `/careteam` | Approved 2026-11-27 (variant A); built 2026-12-06 | [tim.md](tim.md) |
| 9 | InviteCaregiver, EditRecipientSheet | sheet | Approved 2026-11-27 (invite B, edit A); built 2026-12-06 | [invite-and-edit.md](invite-and-edit.md) |
| 10 | Login, invite claim, Akun, onboarding | various | Approved 2026-11-27 (sign-in variant B); built 2026-12-07 | [signin-akun-onboarding.md](signin-akun-onboarding.md) |
| 11 | Register, pending, change password, landing, admin, notifications | various | Approved 2026-11-27 (landing variant B); built 2026-12-07 | [landing-and-account-flows.md](landing-and-account-flows.md) |
| 12 | Kesehatan tab: health card, medication, vaccines, visits, charts, summary (PRD §6.12) | `/recipients/[id]` + Hari Ini | Approved 2026-12-17; step 1 (tab, card, vaccines) built 2026-12-18; medication screens 11–15 approved and built 2026-12-18 (`scripts/e2e-medication.cjs`); visits and health photos 16–22 approved and built 2026-12-23 (`scripts/e2e-health-visits.cjs`); charts and summary 23–29 approved and built 2026-12-24 (`scripts/e2e-health-charts.cjs`) | [health-records.md](health-records.md), [mockups](health-mockups/index.html), [medication mockups](health-mockups/step2.html), [visit mockups](health-mockups/step3.html), [chart and summary mockups](health-mockups/step4.html) |
| 13 | Plan-gated states: health records on Starter, shifts on Pro, Pro capped at 10 profiles | Kesehatan tab, health pages, Hari Ini, `/shifts`, `/recipients` | Approved and built 2026-12-24 (`scripts/e2e-plan-gating.cjs`) | [mockups](plan-gating-mockups/index.html) |
| 14 | Unduh Linimasa (PDF, RPT-008) | `/recipients/[id]` sheet | Approved 2026-12-24; built 2026-12-24 (`scripts/e2e-timeline-export.cjs`) | [timeline-export.md](timeline-export.md), [mockups](timeline-export-mockups/timeline-export.html) |
| 15 | "Kapan?" time step: parts of the day (Pagi/Siang/Sore/Malam) with their own tiles, "Lebih awal", manual hour:minute | Logging and incident sheets | Approved and built 2026-12-24 (`scripts/e2e-time-step.cjs`) | [mockups](time-picker-mockups/index.html) |

Order agreed 2026-11-24: caregiver screens first, then owner screens, then sign-in and settings.
