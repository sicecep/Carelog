// Medication schedule client (PRD §6.12 HRC-002, RFC §21.5). Same argument
// order as healthApi: (workspaceId, recipientId, …, extraHeaders?).

import { api } from "./api-client";
import { formatClock } from "./format-time";
import type { MealInstruction, MedicationStatus } from "./constants.generated";

export interface MedicationPlanInput {
  name: string;
  dose_text: string;
  /** "" = no instruction ("Bebas"). */
  meal_instruction: MealInstruction | "";
  note: string;
  /** "HH:MM", workspace time, sorted. */
  times: string[];
  /** ISO weekdays, Monday = 1. All seven = every day. */
  weekdays: number[];
  /** YYYY-MM-DD, workspace day. */
  start_on: string;
  /** "" = no end. */
  ends_on: string;
}

export type MedicationPlanStatus = "active" | "scheduled" | "ended" | "stopped" | "paused";

export interface MedicationPlan extends MedicationPlanInput {
  id: string;
  status: MedicationPlanStatus;
  /** Workspace day a stopped or paused plan ended; "" otherwise. */
  stopped_on: string;
}

export interface DoseRecorder {
  id: string;
  name: string;
}

/** "open" until someone records it; "unrecorded" once the sweep marked it. */
export type DoseStatus = "open" | MedicationStatus;

export interface DoseView {
  plan_id: string;
  name: string;
  dose_text: string;
  meal_instruction: MealInstruction | "";
  /** RFC 3339. */
  due_at: string;
  status: DoseStatus;
  /** Open and more than 60 minutes past due: shown as "Belum dicatat". */
  overdue: boolean;
  /** Inside the recording window (2 h before to 12 h after) and not recorded. */
  recordable: boolean;
  entry_id: string | null;
  recorded_by: DoseRecorder | null;
  recorded_at: string | null;
  note: string;
}

export type RecordableStatus = Exclude<MedicationStatus, "unrecorded">;

export interface RecordDoseInput {
  plan_id: string;
  due_at: string;
  status: RecordableStatus;
  note: string;
}

/** error.details of a 409 dose_already_recorded. */
export interface DoseAlreadyRecorded {
  recorded_by_name: string;
  recorded_at: string;
}

export interface MedicationSummary {
  active_plans: number;
  doses_today: number;
  /** Includes refused and skipped doses: never show it as "given". */
  recorded_today: number;
}

const base = (recipientId: string) => `/api/v1/recipients/${recipientId}/health`;
const headers = (workspaceId: string, extra?: Record<string, string>) => ({
  ...extra,
  "X-Workspace-ID": workspaceId,
});

export const medicationApi = {
  plans: (workspaceId: string, recipientId: string, extraHeaders?: Record<string, string>) =>
    api.get<MedicationPlan[]>(`${base(recipientId)}/medications`, headers(workspaceId, extraHeaders)),

  addPlan: (workspaceId: string, recipientId: string, input: MedicationPlanInput) =>
    api.post<MedicationPlan>(`${base(recipientId)}/medications`, input, headers(workspaceId)),

  /** Returns the replacement plan, which has a new id. */
  updatePlan: (workspaceId: string, recipientId: string, id: string, input: MedicationPlanInput) =>
    api.put<MedicationPlan>(`${base(recipientId)}/medications/${id}`, input, headers(workspaceId)),

  stopPlan: (workspaceId: string, recipientId: string, id: string) =>
    api.post<null>(`${base(recipientId)}/medications/${id}/stop`, {}, headers(workspaceId)),

  /** date "" = today, which also lists last night's doses still recordable. */
  doses: (workspaceId: string, recipientId: string, date = "", extraHeaders?: Record<string, string>) =>
    api.get<DoseView[]>(
      `${base(recipientId)}/doses${date ? `?date=${encodeURIComponent(date)}` : ""}`,
      headers(workspaceId, extraHeaders)
    ),

  recordDose: (workspaceId: string, recipientId: string, input: RecordDoseInput) =>
    api.post<DoseView>(`${base(recipientId)}/doses`, input, headers(workspaceId)),
};

// Limits mirrored from internal/domain/health.go; the API is the authority.
export const MEDICATION_LIMITS = {
  name: 100,
  dose: 60,
  note: 300,
  times: 6,
  doseNote: 200,
  plans: 30,
} as const;

export const ALL_WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;

/** A dose's time on the workspace clock: "13.00" in id, "13:00" in en. */
export function formatDoseTime(iso: string, locale: string, timezone: string): string {
  return formatClock(iso, locale, timezone);
}

/** A plan's "HH:MM" in the app's style: "07.00" in id. */
export function formatPlanTime(hhmm: string, locale: string): string {
  return locale === "id" ? hhmm.replace(":", ".") : hhmm;
}

export function isEveryDay(weekdays: number[]): boolean {
  return ALL_WEEKDAYS.every((d) => weekdays.includes(d));
}

/** "Sen, Rab, Jum" for ISO weekdays, in the locale's short names. */
export function formatWeekdays(weekdays: number[], locale: string): string {
  // 2024-01-01 was a Monday.
  const fmt = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "id-ID", { weekday: "short", timeZone: "UTC" });
  return [...weekdays]
    .sort((a, b) => a - b)
    .map((d) => fmt.format(new Date(Date.UTC(2024, 0, d))).replace(/\.$/, ""))
    .join(", ");
}

/** "18 Des 2026" for a YYYY-MM-DD day, formatted in UTC so it never shifts. */
export function formatDay(day: string, locale: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

/** What a medication timeline entry written by recording a dose carries. */
export interface DoseEntryInfo {
  planId: string;
  name: string;
  dose: string;
  dueAt: string;
  status: RecordableStatus;
}

/**
 * The dose behind a medication entry, or null for a medication logged by
 * hand. Recording writes value_json {plan_id, name, dose, due_at, status}.
 */
export function doseEntryInfo(entry: { category: string; value_json?: unknown }): DoseEntryInfo | null {
  if (entry.category !== "medication" || !entry.value_json || typeof entry.value_json !== "object") return null;
  const v = entry.value_json as Record<string, unknown>;
  if (typeof v.plan_id !== "string" || typeof v.status !== "string") return null;
  if (v.status !== "given" && v.status !== "refused" && v.status !== "skipped") return null;
  return {
    planId: v.plan_id,
    name: typeof v.name === "string" ? v.name : "",
    dose: typeof v.dose === "string" ? v.dose : "",
    dueAt: typeof v.due_at === "string" ? v.due_at : "",
    status: v.status,
  };
}

/** A dose recorded as refused or skipped: a record, not a medicine given. */
export function isNotGivenDose(entry: { category: string; value_json?: unknown }): boolean {
  const info = doseEntryInfo(entry);
  return info !== null && info.status !== "given";
}

/** Recorded with a status a person chose (not the sweep's "unrecorded"). */
export function isRecorded(d: DoseView): d is DoseView & { status: RecordableStatus } {
  return d.status === "given" || d.status === "refused" || d.status === "skipped";
}

/**
 * The dose the Hari Ini card leads with: the earliest one that can be
 * recorded now, else the next one still to come. null when every dose is
 * done or past its window.
 */
export function nextDose(doses: DoseView[], now: Date): DoseView | null {
  const open = doses.filter((d) => !isRecorded(d));
  return open.find((d) => d.recordable) ?? open.find((d) => Date.parse(d.due_at) > now.getTime()) ?? null;
}
