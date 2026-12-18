import type { ReportEntry } from "@/lib/api-client";
import type { LogCategory } from "@/lib/constants.generated";
import { formatClock } from "@/lib/format-time";
import { isNotGivenDose } from "@/lib/medication";
import { firstName } from "@/lib/today";

/** Someone else's entry in a category today, for the "Sudah dicatat" banner. */
export interface AlreadyLogged {
  /** Subcategory id, e.g. "vitamin_d"; absent for a free-text entry. */
  subcategory?: string;
  /** "08.10", in the workspace timezone. */
  time: string;
  /** First name of whoever logged it. */
  name: string;
  role: "owner" | "caregiver";
}

// The banner applies to medication only (decided 2026-12-03): a double dose
// is the risk; meals and moods are logged many times a day.
const ALREADY_LOGGED_CATEGORIES = ["medication"] as const satisfies readonly LogCategory[];

/**
 * Today's latest entry by someone other than the viewer, per category the
 * logging sheet's "Sudah dicatat hari ini" banner covers (medication only).
 * `entries` must be today's, in the workspace timezone.
 */
export function alreadyLoggedByOthers(
  entries: ReportEntry[],
  viewerId: string,
  locale: string,
  timezone: string
): Partial<Record<LogCategory, AlreadyLogged>> {
  const out: Partial<Record<LogCategory, AlreadyLogged>> = {};
  for (const category of ALREADY_LOGGED_CATEGORIES) {
    let latest: ReportEntry | undefined;
    for (const e of entries) {
      if (e.category !== category || e.contributor_id === viewerId) continue;
      // A refused or skipped dose is not a medicine given (RFC §21.7).
      if (isNotGivenDose(e)) continue;
      if (!latest || e.occurred_at > latest.occurred_at) latest = e;
    }
    if (!latest) continue;
    out[category] = {
      subcategory: latest.subcategory || undefined,
      time: formatClock(latest.occurred_at, locale, timezone),
      name: firstName(latest.contributor_name) || "?",
      role: latest.contributor_role === "owner" ? "owner" : "caregiver",
    };
  }
  return out;
}
