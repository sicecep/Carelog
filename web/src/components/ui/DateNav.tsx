"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ChevronLeft, ChevronRight } from "lucide-react";

/**
 * Date navigation for the recipient timeline (RPT-003 / OWN-009).
 *
 * Prev/next are real <Link>s rather than buttons so the browser back button,
 * middle-click, and "copy link" all behave — an owner comparing two days
 * shouldn't lose their place. The date input is the direct-jump path for
 * anything further than a few taps away.
 *
 * "Today" is computed by the CALLER and passed in, not derived here: the
 * server already knows the workspace timezone, and a browser in a different
 * zone would otherwise disagree about which day is today and render a
 * "next day" arrow into the future.
 *
 * The active `?category=` and `?contributor=` filters ride along, so
 * stepping through days keeps "only meals" or "only this caregiver".
 */
export function DateNav({
  locale,
  recipientId,
  date,
  today,
  minDate,
  category,
  contributor,
}: {
  locale: string;
  recipientId: string;
  /** Currently displayed day, YYYY-MM-DD. */
  date: string;
  /** Today in the workspace timezone, YYYY-MM-DD. */
  today: string;
  /** Oldest reachable day on this plan, YYYY-MM-DD; undefined = unlimited. */
  minDate?: string;
  /** Active `?category=` filter, kept when the day changes. */
  category?: string;
  /** Active `?contributor=` filter, kept when the day changes. */
  contributor?: string;
}) {
  const t = useTranslations("timeline");
  const router = useRouter();

  const hrefFor = (d: string) => {
    const params = new URLSearchParams({ date: d });
    if (category) params.set("category", category);
    if (contributor) params.set("contributor", contributor);
    return `/${locale}/recipients/${recipientId}?${params.toString()}`;
  };

  const shift = (days: number) => {
    // Parse as UTC and shift in whole days: constructing a local Date from
    // "YYYY-MM-DD" then calling setDate() lands on the wrong day for any
    // browser behind UTC, which would silently skip a day for a user in,
    // say, Los Angeles reading a Jakarta workspace.
    const [y, m, dd] = d2parts(d2(date));
    const base = Date.UTC(y, m - 1, dd);
    return new Date(base + days * 86400000).toISOString().slice(0, 10);
  };

  const prev = shift(-1);
  const next = shift(1);

  const atOldest = minDate !== undefined && prev < minDate;
  const atNewest = date >= today;

  // Centre label (recipient-page.md §2 row 2): "Hari ini" over the date, or
  // the date over "kemarin" / "{n} hari lalu". Dates are calendar days, so
  // they are formatted in UTC from their YYYY-MM-DD parts.
  const [y, m, dd] = d2parts(d2(date));
  const dayLabel = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "id-ID", {
    weekday: "long",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y, m - 1, dd)));
  const [ty, tm, td] = d2parts(d2(today));
  const daysAgo = Math.round((Date.UTC(ty, tm - 1, td) - Date.UTC(y, m - 1, dd)) / 86400000);
  const primary = daysAgo <= 0 ? t("today") : dayLabel;
  const secondary = daysAgo <= 0 ? dayLabel : daysAgo === 1 ? t("yesterday") : t("daysAgo", { n: daysAgo });

  const iconButton =
    "touch-target inline-flex shrink-0 items-center justify-center rounded-full text-[var(--color-text)]";

  return (
    <div>
      <nav
        aria-label={t("dateNavLabel")}
        className="flex items-center gap-1 rounded-lg border-[1.5px] border-[var(--color-border-strong)] bg-[var(--color-surface)] p-1"
        data-testid="date-nav"
      >
        {atOldest ? (
          // Disabled rather than hidden: the boundary is information. A Free
          // owner should see that older days exist and are simply out of reach.
          <span
            role="link"
            aria-disabled="true"
            aria-label={t("prevDay")}
            data-testid="date-prev-disabled"
            className={`${iconButton} cursor-not-allowed opacity-35`}
          >
            <ChevronLeft size={24} aria-hidden="true" />
          </span>
        ) : (
          <Link href={hrefFor(prev)} aria-label={t("prevDay")} data-testid="date-prev" className={`${iconButton} hover:bg-[var(--color-surface-hover)]`}>
            <ChevronLeft size={24} aria-hidden="true" />
          </Link>
        )}

        {/* The centre opens the phone's date picker; the input itself is
            visually hidden but stays the accessible control. */}
        <label className="relative flex min-h-14 min-w-0 flex-1 cursor-pointer flex-col items-center justify-center rounded-md px-2 text-center hover:bg-[var(--color-surface-hover)]">
          <span className="font-semibold text-[var(--color-text)]" data-testid="date-label">
            {primary}
          </span>
          <span className="text-base leading-tight text-[var(--color-text-muted)]">{secondary}</span>
          <span className="sr-only">{t("dateLabel")}</span>
          <input
            id="timeline-date"
            type="date"
            value={date}
            max={today}
            min={minDate}
            onClick={(e) => {
              try {
                e.currentTarget.showPicker();
              } catch {
                // Older browsers open the picker on focus/click by themselves.
              }
            }}
            onChange={(e) => {
              const v = e.target.value;
              if (v) router.push(hrefFor(v));
            }}
            data-testid="date-input"
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
          />
        </label>

        {atNewest ? (
          <span
            role="link"
            aria-disabled="true"
            aria-label={t("nextDay")}
            data-testid="date-next-disabled"
            className={`${iconButton} cursor-not-allowed opacity-35`}
          >
            <ChevronRight size={24} aria-hidden="true" />
          </span>
        ) : (
          <Link href={hrefFor(next)} aria-label={t("nextDay")} data-testid="date-next" className={`${iconButton} hover:bg-[var(--color-surface-hover)]`}>
            <ChevronRight size={24} aria-hidden="true" />
          </Link>
        )}
      </nav>

      {date !== today && (
        <Link
          href={hrefFor(today)}
          data-testid="date-today"
          className="touch-target mt-1 inline-flex items-center px-1 text-base font-semibold text-[var(--color-accent)]"
        >
          {t("backToToday")}
        </Link>
      )}
    </div>
  );
}

/** Narrow a YYYY-MM-DD string, falling back to today's UTC date if malformed. */
function d2(s: string): string {
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : new Date().toISOString().slice(0, 10);
}

function d2parts(s: string): [number, number, number] {
  const [y, m, d] = s.split("-").map(Number);
  return [y, m, d];
}
