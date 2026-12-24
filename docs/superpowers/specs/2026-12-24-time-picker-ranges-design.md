# "Kapan?" time step: parts of the day and a manual time — design

Approved 2026-12-24. Mockups: `docs/design/time-picker-mockups/index.html`.

## Why
Caregivers backfilling an entry often know the exact time ("14.07") or only
the part of the day. Today the step offers three fixed blocks (Pagi 08.00,
Siang 12.00, Sore 16.00) and a flat list of the last six half-hour slots, so
an evening entry or an exact minute can't be recorded.

## Goals
- Four parts of the day: Pagi 05–11, Siang 11–15, Sore 15–18, Malam 18–24.
- Tapping a part selects its default time at once (choice B) and shows that
  part's half-hour tiles to refine it.
- "Lebih awal" adds the previous part's tiles; from Pagi it adds 00.00–04.30.
- A manual hour:minute field, any minute.
- Same step for the logging sheet and the incident sheet (shared component).

## Non-goals
- No other day than today (LOG-003 "current calendar day only" stays).
- No change to the API or stored data: the sheet still sends one instant.

## Anti-goals
- A future time must never be savable (tile, part or manual field).
- One tap must still be enough for "tadi pagi".

## Behaviour
- Defaults: Pagi 08.00, Siang 12.00, Sore 16.00, Malam 19.00. If the default is
  still in the future, the part selects its latest past half-hour slot.
- A part whose start hasn't passed is shown dimmed and disabled.
- Tiles inside a part: half-hour steps from the part's start to its end, past
  ones only.
- Tapping a tile picks it and closes the step. With a part selected, a primary
  "Pakai {Bagian} · {jam}" button closes the step on the part's time.
- Manual field + "Pakai": rejects a time later than the moment the sheet was
  opened with "Jam {jam} belum lewat. Pilih jam sebelum {sekarang}." The label
  on the time row is the exact clock ("14.07").
- Time row label for a part stays "Pagi · 08.00"; a refined tile shows the
  clock only.

## Approaches
- **A (picked): native `<input type="time">`.** No dependency; the browser
  handles accessibility; Android shows its clock dialog, iPhone a wheel.
  Looks a little different per platform.
- B: two custom numeric boxes (hour, minute). Uniform look, but validation,
  focus and screen-reader handling are ours, and typos are likelier.

## Docs
- PRD LOG-003: replace "No time-picker wheel — tap chips only" with the parts
  of the day + manual time rule.
- `docs/design/logging-sheet.md` §2 time step, if it describes the old step.

## Left to the builder
Component split inside `sheet-fields.tsx`, test ids, i18n key names (id + en),
and whether `buildBackfillOptions` is replaced or extended.
