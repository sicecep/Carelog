// Task lists for Hari Ini and the recipient Tugas tab (DESIGN.md task row,
// docs/design/recipient-page.md §4). Every comparison uses the workspace's
// wall clock ("YYYY-MM-DD" + "HH:MM" strings), so the server render and the
// phone agree; the TSK-003 overdue sweep stays the authority.

import type { Task } from "@/lib/api-client";
import { shiftDay } from "@/lib/day";

/** An open task as a list shows it. */
export interface OpenTask {
  task: Task;
  /** "14.00", "Hari ini" or "Sel, 2 Des · 09.00", in the workspace timezone. */
  dueLabel: string;
  overdue: boolean;
}

/** A task completed this week, newest first. */
export interface DoneTask {
  task: Task;
  /** "Kam, 3 Des". */
  doneLabel: string;
}

// "Selesai minggu ini": the last seven days, today included.
const DONE_WINDOW_DAYS = 6;

/** "14:00" → "14.00" in Indonesian, as formatClock renders times. */
export const wallClock = (hhmm: string, locale: string) => (locale === "en" ? hhmm : hhmm.replace(":", "."));

const dayFormat = (locale: string) =>
  new Intl.DateTimeFormat(locale === "en" ? "en-US" : "id-ID", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });

/**
 * Open tasks, overdue first, then by due date and time. `todayLabel` is what
 * a task due today with no time reads ("Hari ini" / "Tenggat hari ini").
 */
export function openTasks(
  tasks: readonly Task[],
  today: string,
  nowClock: string,
  locale: string,
  todayLabel: string
): OpenTask[] {
  const now = `${today}T${nowClock}`;
  const fmt = dayFormat(locale);
  return tasks
    .filter((task) => task.status !== "done")
    .map((task) => {
      const due = `${task.due_date}T${task.due_time ?? "23:59"}`;
      const time = task.due_time ? wallClock(task.due_time, locale) : "";
      const dueLabel =
        task.due_date === today
          ? time || todayLabel
          : [fmt.format(new Date(`${task.due_date}T00:00:00Z`)), time].filter(Boolean).join(" · ");
      return { task, dueLabel, overdue: due < now, sortKey: due };
    })
    .sort((a, b) => Number(b.overdue) - Number(a.overdue) || a.sortKey.localeCompare(b.sortKey))
    .map(({ task, dueLabel, overdue }) => ({ task, dueLabel, overdue }));
}

/** Tasks completed in the last seven days (workspace days), newest first. */
export function doneThisWeek(tasks: readonly Task[], today: string, timezone: string, locale: string): DoneTask[] {
  const from = shiftDay(today, -DONE_WINDOW_DAYS);
  const dayOf = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date(iso));
  const fmt = dayFormat(locale);
  return tasks
    .filter((task) => task.status === "done" && task.completed_at && dayOf(task.completed_at) >= from)
    .sort((a, b) => (b.completed_at ?? "").localeCompare(a.completed_at ?? ""))
    .map((task) => ({ task, doneLabel: fmt.format(new Date(`${dayOf(task.completed_at!)}T00:00:00Z`)) }));
}
