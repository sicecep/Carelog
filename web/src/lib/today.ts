// Pure helpers for the caregiver "Hari Ini" home (docs/design/hari-ini-pengasuh.md).
// Every time-of-day decision uses the workspace timezone, never the server's
// or the phone's, so the server render and the phone agree.

export type DayPeriod = "morning" | "afternoon" | "evening" | "night";

// Indonesian greeting boundaries: pagi until 11.00, siang until 15.00, sore
// until 18.00, malam after that.
const AFTERNOON_FROM_HOUR = 11;
const EVENING_FROM_HOUR = 15;
const NIGHT_FROM_HOUR = 18;
const MORNING_FROM_HOUR = 4;

const MONTHS_PER_YEAR = 12;

/** HH:MM (24h) for `now` in the given IANA timezone. */
export function clockInTimezone(now: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return `${get("hour")}:${get("minute")}`;
}

/** Greeting period for a HH:MM wall-clock time. */
export function dayPeriod(clock: string): DayPeriod {
  const hour = Number(clock.slice(0, 2));
  if (hour >= MORNING_FROM_HOUR && hour < AFTERNOON_FROM_HOUR) return "morning";
  if (hour >= AFTERNOON_FROM_HOUR && hour < EVENING_FROM_HOUR) return "afternoon";
  if (hour >= EVENING_FROM_HOUR && hour < NIGHT_FROM_HOUR) return "evening";
  return "night";
}

/**
 * Whole years and months between a YYYY-MM-DD birth date and today
 * (YYYY-MM-DD). Undefined when the date is missing, malformed or in the future.
 */
export function ageBetween(
  dateOfBirth: string | undefined,
  today: string
): { years: number; months: number } | undefined {
  if (!dateOfBirth) return undefined;
  const [by, bm, bd] = dateOfBirth.split("-").map(Number);
  const [ty, tm, td] = today.split("-").map(Number);
  if ([by, bm, bd, ty, tm, td].some((n) => !Number.isFinite(n))) return undefined;
  let total = (ty - by) * MONTHS_PER_YEAR + (tm - bm);
  if (td < bd) total -= 1;
  if (total < 0) return undefined;
  return { years: Math.floor(total / MONTHS_PER_YEAR), months: total % MONTHS_PER_YEAR };
}

/** First word of a name ("Sari Wulandari" → "Sari"); "" for a blank name. */
export function firstName(name: string | undefined): string {
  return name?.trim().split(/\s+/)[0] ?? "";
}

/** "A", "A & B", "A, B & C": the spec's list style, with the locale's "&". */
export function joinNames(names: string[], and: string): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} ${and} ${names[names.length - 1]}`;
}
