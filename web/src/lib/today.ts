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

/** First word of a name ("Sari Wulandari" → "Sari"); "" for a blank name. */
export function firstName(name: string | undefined): string {
  return name?.trim().split(/\s+/)[0] ?? "";
}

/**
 * First name of the owner an incident report goes to, for "Rina (Pengelola)
 * akan melihatnya"; undefined when the viewer is the only owner.
 */
export function ownerToNotify(
  members: readonly { user_id: string; role: string; is_active: boolean; full_name?: string }[],
  viewerId: string
): string | undefined {
  const owner = members.find((m) => m.role === "owner" && m.is_active && m.user_id !== viewerId);
  return owner ? firstName(owner.full_name) || undefined : undefined;
}

/** "A", "A & B", "A, B & C": the spec's list style, with the locale's "&". */
export function joinNames(names: string[], and: string): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} ${and} ${names[names.length - 1]}`;
}
