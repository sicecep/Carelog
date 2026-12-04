// The recipient Linimasa (docs/design/recipient-page.md §2, variant B): one
// chronological rail for the day, entries, incidents and shift check-in /
// check-out together, grouped into Pagi / Siang / Sore / Malam.

import type { Incident, ReportEntry, ShiftRow } from "@/lib/api-client";
import { clockInTimezone, dayPeriod, type DayPeriod } from "@/lib/today";

export type TimelineItem =
  | { kind: "entry"; at: string; entry: ReportEntry }
  | { kind: "incident"; at: string; incident: Incident }
  | { kind: "shiftStart"; at: string; shift: ShiftRow }
  | { kind: "shiftEnd"; at: string; shift: ShiftRow };

export interface TimelineGroup {
  period: DayPeriod;
  items: TimelineItem[];
}

/** Whose item it is: the entry's logger, the incident's reporter, the shift's caregiver. */
export function itemAuthor(item: TimelineItem): string {
  switch (item.kind) {
    case "entry":
      return item.entry.contributor_id;
    case "incident":
      return item.incident.reporter_id;
    default:
      return item.shift.caregiver_id;
  }
}

export function itemKey(item: TimelineItem): string {
  switch (item.kind) {
    case "entry":
      return `e-${item.entry.id}`;
    case "incident":
      return `i-${item.incident.id}`;
    default:
      return `${item.kind}-${item.shift.id}`;
  }
}

/**
 * The day's items, oldest first, in consecutive day-period groups. A group
 * starts whenever the period changes, so an entry at 01.00 opens the day as
 * "Malam" instead of being filed after the evening.
 */
export function buildTimeline(
  entries: readonly ReportEntry[],
  incidents: readonly Incident[],
  shifts: readonly ShiftRow[],
  timezone: string
): TimelineGroup[] {
  const items: TimelineItem[] = [
    ...entries.map((entry) => ({ kind: "entry" as const, at: entry.occurred_at, entry })),
    ...incidents.map((incident) => ({ kind: "incident" as const, at: incident.occurred_at, incident })),
    ...shifts.flatMap((shift) => {
      const start: TimelineItem = { kind: "shiftStart", at: shift.checked_in_at, shift };
      return shift.checked_out_at
        ? [start, { kind: "shiftEnd" as const, at: shift.checked_out_at, shift }]
        : [start];
    }),
  ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));

  const groups: TimelineGroup[] = [];
  for (const item of items) {
    const period = dayPeriod(clockInTimezone(new Date(item.at), timezone));
    const last = groups[groups.length - 1];
    if (last && last.period === period) last.items.push(item);
    else groups.push({ period, items: [item] });
  }
  return groups;
}
