// Linimasa PDF export client (docs/superpowers/specs/2026-12-24-timeline-pdf-export-design.md).
// Owner only, Starter and Pro. The API builds the file on every request and
// keeps no copy.

import { APIError } from "./api-client";
import { shiftDay } from "./day";

/** Days in one file, mirrored from service.MaxTimelineExportDays. */
export const MAX_EXPORT_DAYS = 31;

/** Days in the default range: the last week, today included. */
export const DEFAULT_EXPORT_DAYS = 7;

export type ExportError = "date" | "future" | "order" | "history" | "maxDays";

export interface ExportErrors {
  from?: ExportError;
  to?: ExportError;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Mirrors validateTimelineExportRequest. today is the workspace day;
 * historyDays is the plan's window (null on Pro).
 */
export function validateExportRange(from: string, to: string, today: string, historyDays: number | null): ExportErrors {
  const errors: ExportErrors = {};
  const toOk = DAY.test(to);
  if (!toOk) errors.to = "date";
  else if (to > today) errors.to = "future";

  if (!DAY.test(from)) errors.from = "date";
  else if (!toOk) {
    // Nothing to compare against.
  } else if (from > to) errors.from = "order";
  else if (historyDays !== null && from < shiftDay(today, -(historyDays - 1))) errors.from = "history";
  else if (shiftDay(from, MAX_EXPORT_DAYS - 1) < to) errors.to = "maxDays";
  return errors;
}

/** "linimasa-….pdf" from Content-Disposition, or a fallback. */
function filenameOf(disposition: string | null): string {
  const match = disposition?.match(/filename="([^"]+)"/);
  return match?.[1] ?? "linimasa.pdf";
}

/** Fetches the PDF; throws APIError with the server's code on refusal. */
export async function exportTimelinePdf(
  workspaceId: string,
  recipientId: string,
  from: string,
  to: string
): Promise<{ blob: Blob; filename: string }> {
  const q = new URLSearchParams({ from, to });
  const res = await fetch(`/api/v1/recipients/${recipientId}/timeline/export?${q}`, {
    headers: { "X-Workspace-ID": workspaceId },
    credentials: "include",
  });
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new APIError(body?.error ?? { code: "internal_error", message: res.statusText, status: res.status });
  }
  return { blob: await res.blob(), filename: filenameOf(res.headers.get("Content-Disposition")) };
}

/**
 * How long the blob URL stays valid. iOS Safari asks before downloading and
 * reads the blob only after the tap, so a short delay breaks the download.
 */
const BLOB_URL_TTL_MS = 60_000;

/** Hands a blob to the browser as a download. */
export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), BLOB_URL_TTL_MS);
}
