// Backfill time choices for the "Kapan?" step (LOG-003 Mode 2).
//
// Parts of the day (Pagi/Siang/Sore/Malam) with their own half-hour tiles, plus
// a manual hour:minute (PRD LOG-003, revised 2026-12-24; this replaced the
// earlier "tap chips only" rule). Backfill stays "current calendar day only"
// and never returns a future time: a caregiver at 09:00 must not be able to
// backdate an entry to 16:00.

export interface BackfillOption {
  /** Stable key used for i18n lookup and React keys. */
  key: string;
  /** Concrete timestamp this option resolves to. */
  date: Date;
  /** "block" is a part of the day (Pagi/Siang/Sore/Malam), "slot" a clock time. */
  kind: "block" | "slot";
  /** For slots: the "HH:MM" label rendered on the chip. */
  label?: string;
}

/** Broad blocks from the PRD: Pagi 08:00, Siang 12:00, Sore 16:00. */
const BLOCKS: { key: string; hour: number }[] = [
  { key: "morning", hour: 8 },
  { key: "midday", hour: 12 },
  { key: "afternoon", hour: 16 },
];

function atTime(base: Date, hours: number, minutes: number): Date {
  const d = new Date(base);
  d.setHours(hours, minutes, 0, 0);
  return d;
}

/**
 * Builds the backfill choices for `now`, newest first.
 *
 * - `slots`: 30-minute steps going back from the last half-hour boundary,
 *   capped at `maxSlots` so the sheet stays tappable on a 360px phone.
 * - `blocks`: named parts of the day, filtered to those already past.
 *
 * Everything is clamped to today (never crosses midnight backwards) and never
 * returns a future time.
 */
export function buildBackfillOptions(now: Date = new Date(), maxSlots = 8): {
  slots: BackfillOption[];
  blocks: BackfillOption[];
} {
  const midnight = atTime(now, 0, 0);

  // Round DOWN to the previous 30-minute boundary. Rounding up would produce a
  // future timestamp, which the "current day only" rule forbids.
  const flooredMinutes = now.getMinutes() < 30 ? 0 : 30;
  const cursor = atTime(now, now.getHours(), flooredMinutes);

  const slots: BackfillOption[] = [];
  for (let i = 0; i < maxSlots; i++) {
    const d = new Date(cursor.getTime() - i * 30 * 60 * 1000);
    if (d < midnight) break; // don't spill into yesterday
    slots.push({
      key: `slot-${d.getHours()}-${d.getMinutes()}`,
      date: d,
      kind: "slot",
      label: `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`,
    });
  }

  const blocks: BackfillOption[] = BLOCKS.map(({ key, hour }) => ({
    key,
    date: atTime(now, hour, 0),
    kind: "block" as const,
  })).filter((b) => b.date <= now);

  return { slots, blocks };
}

// ---- Parts of the day ------------------------------------------------------

export type DayPartKey = "morning" | "midday" | "afternoon" | "evening";

/** Whole hours, end exclusive: {5, 11} is 05.00 up to 10.59. */
export interface TimeRange {
  startHour: number;
  endHour: number;
}

export interface DayPart extends TimeRange {
  key: DayPartKey;
  /** The time a part stands for when picked as "kira-kira". */
  defaultHour: number;
}

export const DAY_PARTS: readonly DayPart[] = [
  { key: "morning", startHour: 5, endHour: 11, defaultHour: 8 },
  { key: "midday", startHour: 11, endHour: 15, defaultHour: 12 },
  { key: "afternoon", startHour: 15, endHour: 18, defaultHour: 16 },
  { key: "evening", startHour: 18, endHour: 24, defaultHour: 19 },
];

/** Before Pagi: reachable only through "Lebih awal" from Pagi. */
const EARLY_HOURS: TimeRange = { startHour: 0, endHour: 5 };
const RANGES: readonly TimeRange[] = [EARLY_HOURS, ...DAY_PARTS];

const SLOT_MINUTES = 30;

function slot(d: Date): BackfillOption {
  return {
    key: `slot-${d.getHours()}-${d.getMinutes()}`,
    date: d,
    kind: "slot",
    label: `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`,
  };
}

/** The range's half-hour slots that are not after `now`, earliest first. */
export function rangeSlots(range: TimeRange, now: Date): BackfillOption[] {
  const out: BackfillOption[] = [];
  for (let m = range.startHour * 60; m < range.endHour * 60; m += SLOT_MINUTES) {
    const d = atTime(now, Math.floor(m / 60), m % 60);
    if (d > now) break;
    out.push(slot(d));
  }
  return out;
}

/**
 * A part picked as a whole: its default hour, or the latest past half hour
 * when the default is still ahead. Null before the part has started.
 */
export function partOption(part: DayPart, now: Date): BackfillOption | null {
  const slots = rangeSlots(part, now);
  if (slots.length === 0) return null;
  const preferred = atTime(now, part.defaultHour, 0);
  const date = preferred <= now ? preferred : slots[slots.length - 1].date;
  return { key: part.key, date, kind: "block" };
}

/** The range just before this one; null once it starts at midnight. */
export function previousRange(range: TimeRange): TimeRange | null {
  const prev = RANGES.find((r) => r.endHour === range.startHour);
  return prev ? { startHour: prev.startHour, endHour: prev.endHour } : null;
}

/** The part of the day holding this time; null for 00.00–04.59. */
export function partOf(date: Date): DayPart | null {
  const h = date.getHours();
  return DAY_PARTS.find((p) => h >= p.startHour && h < p.endHour) ?? null;
}

export type ManualResult = { ok: true; option: BackfillOption } | { ok: false; reason: "empty" | "future" };

/** An `<input type="time">` value ("HH:MM") as a time today, refused if after `now`. */
export function manualOption(value: string, now: Date): ManualResult {
  const match = /^(\d{2}):(\d{2})/.exec(value);
  if (!match) return { ok: false, reason: "empty" };
  const date = atTime(now, Number(match[1]), Number(match[2]));
  if (date > now) return { ok: false, reason: "future" };
  return { ok: true, option: { ...slot(date), key: "manual" } };
}
