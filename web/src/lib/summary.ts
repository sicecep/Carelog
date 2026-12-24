// Doctor summary client (PRD §6.12 HRC-006, RFC §21.5). Owner only, Starter
// and Pro. Nothing is stored: the API builds the page on every request.

import { api } from "./api-client";
import type { ChartMetric } from "./constants.generated";
import type { ChartPoint } from "./charts";
import { shiftDay } from "./day";
import type { Allergy, HealthCard, Insurance, Vaccination } from "./health";
import type { Visit } from "./visits";

/** Canonical order, mirrored from internal/service/health_summary.go. */
export const SUMMARY_SECTIONS = ["card", "medication", "visits", "vaccines", "charts"] as const;
export type SummarySection = (typeof SUMMARY_SECTIONS)[number];

/** Pro's cap on a period; plans with a history window use that instead. */
export const MAX_SUMMARY_DAYS = 366;

export interface SummaryRequest {
  /** YYYY-MM-DD, workspace days, inclusive. */
  from: string;
  to: string;
  sections: SummarySection[];
  insurance: boolean;
}

export interface SummaryCard {
  allergy_status: HealthCard["allergy_status"];
  allergies: Allergy[];
  conditions: string[];
  blood_type: HealthCard["blood_type"];
  rhesus: HealthCard["rhesus"];
  /** Only when the owner ticked it. */
  insurance: Insurance | null;
}

export interface SummaryMedication {
  name: string;
  dose_text: string;
  /** "07.00" */
  times: string[];
  given: number;
  refused_or_skipped: number;
  unrecorded: number;
}

export interface SummaryChart {
  metric: ChartMetric;
  points: ChartPoint[];
}

/** Sections not requested are null; requested ones without data are empty. */
export interface Summary {
  recipient: { name: string; age_years: number | null };
  from: string;
  to: string;
  created_on: string;
  sections: SummarySection[];
  card: SummaryCard | null;
  medication: SummaryMedication[] | null;
  visits: Visit[] | null;
  vaccines: Vaccination[] | null;
  charts: SummaryChart[] | null;
}

export type SummaryError = "date" | "future" | "order" | "history" | "maxDays" | "sections";

export interface SummaryErrors {
  from?: SummaryError;
  to?: SummaryError;
  sections?: SummaryError;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Mirrors validateSummaryRequest. historyDays is the plan's window (null on
 * Pro); today is the workspace day.
 */
export function validateSummaryRequest(req: SummaryRequest, today: string, historyDays: number | null): SummaryErrors {
  const errors: SummaryErrors = {};
  const toOk = DAY.test(req.to);
  if (!toOk) errors.to = "date";
  else if (req.to > today) errors.to = "future";

  if (!DAY.test(req.from)) errors.from = "date";
  else if (!toOk) {
    // Nothing to compare against.
  } else if (req.from > req.to) errors.from = "order";
  else if (historyDays !== null && req.from < shiftDay(today, -(historyDays - 1))) errors.from = "history";
  else if (historyDays === null && req.from <= shiftDay(req.to, -MAX_SUMMARY_DAYS)) errors.from = "maxDays";

  if (req.sections.length === 0) errors.sections = "sections";
  return errors;
}

/** Maps a server validation_error message ("from: …") to the form's errors. */
export function summaryErrorsFromServer(message: string): SummaryErrors {
  const errors: SummaryErrors = {};
  for (const part of message.split(";")) {
    const [field, ...rest] = part.split(":");
    const text = rest.join(":");
    const name = field.trim();
    if (name === "sections") errors.sections = "sections";
    else if (name === "to") errors.to = text.includes("future") ? "future" : "date";
    else if (name === "from") {
      errors.from = text.includes("days back")
        ? "history"
        : text.includes("at most")
          ? "maxDays"
          : text.includes("after")
            ? "order"
            : "date";
    }
  }
  return errors;
}

export function summaryQuery(req: SummaryRequest): string {
  const q = new URLSearchParams({ from: req.from, to: req.to, sections: req.sections.join(",") });
  if (req.insurance) q.set("insurance", "1");
  return q.toString();
}

/** Reads the print page's query; unknown sections are dropped. */
export function parseSummaryQuery(query: { from?: string; to?: string; sections?: string; insurance?: string }): SummaryRequest {
  const wanted = new Set((query.sections ?? "").split(","));
  return {
    from: query.from ?? "",
    to: query.to ?? "",
    sections: SUMMARY_SECTIONS.filter((s) => wanted.has(s)),
    insurance: query.insurance === "1",
  };
}

export const summaryApi = {
  get: (workspaceId: string, recipientId: string, req: SummaryRequest, extraHeaders?: Record<string, string>) =>
    api.get<Summary>(`/api/v1/recipients/${recipientId}/health/summary?${summaryQuery(req)}`, {
      ...extraHeaders,
      "X-Workspace-ID": workspaceId,
    }),
};
