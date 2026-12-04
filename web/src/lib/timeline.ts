// The recipient Linimasa (docs/design/recipient-page.md §2, variant B): one
// chronological rail for the day, entries, incidents and shift check-in /
// check-out together, grouped into Pagi / Siang / Sore / Malam.

import type { Incident, ReportEntry, ShiftRow } from "@/lib/api-client";
import { clockInTimezone, dayPeriod, type DayPeriod } from "@/lib/today";

export type TimelineItem =
  | { kind: "entry"; at: string; entry: ReportEntry }
  | { kind: "incident"; at: string; incident: Incident }
  | { kind: "shiftStart"; at: string; shift: ShiftRow }
  | { kind: "shiftEnd"; at: string; shift: ShiftRow }
  // One day-end summary (CGR-007): the entries one person filed together.
  | { kind: "summary"; at: string; entries: ReportEntry[] };

export interface TimelineGroup {
  /** A day period, or "summary" for a "Ringkasan akhir hari · {time}" group. */
  period: DayPeriod | "summary";
  items: TimelineItem[];
}

/** Whose item it is: the entry's logger, the incident's reporter, the shift's caregiver. */
export function itemAuthor(item: TimelineItem): string {
  switch (item.kind) {
    case "entry":
      return item.entry.contributor_id;
    case "summary":
      return item.entries[0].contributor_id;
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
    case "summary":
      return `s-${item.entries[0].id}`;
    case "incident":
      return `i-${item.incident.id}`;
    default:
      return `${item.kind}-${item.shift.id}`;
  }
}

/**
 * The day's items, oldest first, in consecutive day-period groups. A group
 * starts whenever the period changes, so an entry at 01.00 opens the day as
 * "Malam" instead of being filed after the evening. Day-end summary entries
 * (is_summary) are gathered per person and save minute into their own
 * "Ringkasan akhir hari" group, without per-row times (summary-sheet.md §2).
 */
export function buildTimeline(
  entries: readonly ReportEntry[],
  incidents: readonly Incident[],
  shifts: readonly ShiftRow[],
  timezone: string
): TimelineGroup[] {
  const summaries = new Map<string, ReportEntry[]>();
  for (const e of entries) {
    if (!e.is_summary) continue;
    const key = `${e.contributor_id}|${e.occurred_at.slice(0, 16)}`;
    summaries.set(key, [...(summaries.get(key) ?? []), e]);
  }
  const items: TimelineItem[] = [
    ...entries.filter((e) => !e.is_summary).map((entry) => ({ kind: "entry" as const, at: entry.occurred_at, entry })),
    ...[...summaries.values()].map((group) => ({ kind: "summary" as const, at: group[0].occurred_at, entries: group })),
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
    if (item.kind === "summary") {
      groups.push({ period: "summary", items: [item] });
      continue;
    }
    const period = dayPeriod(clockInTimezone(new Date(item.at), timezone));
    const last = groups[groups.length - 1];
    if (last && last.period === period) last.items.push(item);
    else groups.push({ period, items: [item] });
  }
  return groups;
}

/** A row in a summary group: identical ticks folded into "Camilan ×2". */
export interface SummaryRow {
  entry: ReportEntry;
  count: number;
}

/**
 * Folds a summary's entries into rows: same category and option → one row
 * with the total (an older count-based summary carries its count in
 * value_number). Notes stay separate.
 */
export function summaryRows(entries: readonly ReportEntry[]): SummaryRow[] {
  const rows: SummaryRow[] = [];
  const byKey = new Map<string, SummaryRow>();
  for (const e of entries) {
    const n = e.value_number && e.value_number > 0 ? e.value_number : 1;
    if (e.category === "note") {
      rows.push({ entry: e, count: 1 });
      continue;
    }
    const key = `${e.category}:${e.subcategory ?? ""}`;
    const row = byKey.get(key);
    if (row) row.count += n;
    else {
      const fresh = { entry: e, count: n };
      byKey.set(key, fresh);
      rows.push(fresh);
    }
  }
  return rows;
}
