// Doctor visits client (PRD §6.12 HRC-004, RFC §21.5). Owner only: the API
// answers 403 to caregivers and viewers.

import { api } from "./api-client";
import { PHOTO_LIMITS, type HealthFile } from "./health-files";

export interface VisitInput {
  /** YYYY-MM-DD, not after today. */
  visited_on: string;
  /** YYYY-MM-DD after visited_on, or "" for none. */
  next_visit_on: string;
  reason: string;
  /** Doctor or clinic. */
  doctor: string;
  /** "Kata dokter". */
  result: string;
  /** "Saran". */
  advice: string;
}

export interface Visit extends VisitInput {
  id: string;
  files: HealthFile[];
  updated_at: string;
}

/** The visits row of the health tab (owner only). */
export interface VisitSummary {
  count: number;
  /** YYYY-MM-DD, or "" when no check-up is ahead. */
  next_checkup_on: string;
}

// Limits mirrored from internal/domain/health.go. The API is the authority.
export const VISIT_LIMITS = {
  reason: 200,
  doctor: 100,
  result: 1000,
  advice: 1000,
  photos: PHOTO_LIMITS.visit,
  visits: 300,
} as const;

const base = (recipientId: string) => `/api/v1/recipients/${recipientId}/health/visits`;
const headers = (workspaceId: string, extra?: Record<string, string>) => ({ ...extra, "X-Workspace-ID": workspaceId });

export const visitsApi = {
  /** Newest first, each with its photos signed. */
  list: (workspaceId: string, recipientId: string, extraHeaders?: Record<string, string>) =>
    api.get<Visit[]>(base(recipientId), headers(workspaceId, extraHeaders)),

  add: (workspaceId: string, recipientId: string, input: VisitInput) =>
    api.post<Visit>(base(recipientId), input, headers(workspaceId)),

  /** Edits send the full record. */
  update: (workspaceId: string, recipientId: string, id: string, input: VisitInput) =>
    api.patch<Visit>(`${base(recipientId)}/${id}`, input, headers(workspaceId)),

  remove: (workspaceId: string, recipientId: string, id: string) =>
    api.delete<null>(`${base(recipientId)}/${id}`, headers(workspaceId)),
};

/**
 * "22 Nov 2026", or "Selasa, 29 Des 2026" with the weekday. Formatted in UTC:
 * the value is a calendar date, so the phone's timezone must not move it.
 */
export function formatVisitDay(value: string, locale: string, withWeekday = false): string {
  const [y, m, d] = value.split("-").map(Number);
  return new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "id-ID", {
    weekday: withWeekday ? "long" : undefined,
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y, m - 1, d)));
}

/** The day after a YYYY-MM-DD date: the earliest next check-up. */
export function dayAfter(value: string): string {
  const [y, m, d] = value.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
}
