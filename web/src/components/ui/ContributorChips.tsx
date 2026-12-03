"use client";

import Link from "next/link";
import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import { CONTRIBUTOR_DOT, type ContributorTone } from "@/lib/contributors";

/**
 * Contributor chips for the recipient timeline (RPT-002).
 *
 * A horizontally scrollable row of chips: "All" plus one per contributor
 * who wrote at least one entry or incident on the visible day.
 *
 * The chips are real <Link>s carrying the `?contributor=<uuid>` state so
 * the browser back button, "copy link", and shared URLs all preserve the
 * filter — same treatment as the date nav. The active chip is derived
 * from the URL, not from local state, so a server-side render with a
 * ?contributor= param already highlights the right chip on first paint.
 *
 * Preserves the current `?date=` and `?category=` so switching
 * contributors doesn't silently jump the caller back to today or drop
 * the category filter.
 */
export function ContributorChips({
  locale,
  recipientId,
  contributors,
  activeContributorId,
  date,
  category,
}: {
  locale: string;
  recipientId: string;
  /** All contributors who touched this day. Order is preserved. */
  contributors: Array<{ id: string; name: string; tone?: ContributorTone }>;
  /** The currently filtered contributor id, or undefined for "All". */
  activeContributorId?: string;
  /** The currently viewed day (YYYY-MM-DD), preserved across chip clicks. */
  date: string;
  /** The active `?category=` filter, preserved across chip clicks. */
  category?: string;
}) {
  const t = useTranslations("timeline");

  // De-dupe by id: an owner who both wrote an entry AND filed an incident
  // would otherwise show up twice.
  const unique = useMemo(() => {
    const seen = new Set<string>();
    return contributors.filter((c) => {
      if (!c.id || seen.has(c.id)) return false;
      seen.add(c.id);
      return true;
    });
  }, [contributors]);

  // If only one person contributed, the filter is noise — hide it.
  if (unique.length <= 1) return null;

  const hrefFor = (contributorId?: string) => {
    const params = new URLSearchParams();
    if (date) params.set("date", date);
    if (category) params.set("category", category);
    if (contributorId) params.set("contributor", contributorId);
    const qs = params.toString();
    return `/${locale}/recipients/${recipientId}${qs ? `?${qs}` : ""}`;
  };

  const isAll = !activeContributorId;

  return (
    <nav
      aria-label={t("contributorFilterLabel")}
      data-testid="contributor-chips"
      // overflow-x-auto keeps the row scrollable on narrow phones without
      // wrapping — the PRD calls for horizontally scrollable chips
      // specifically so the tap targets never shrink.
      className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1 [mask-image:linear-gradient(to_right,black_calc(100%-24px),transparent)]"
    >
      <ChipLink
        href={hrefFor(undefined)}
        active={isAll}
        testid="contributor-chip-all"
        label={t("contributorAll")}
      />
      {unique.map((c) => (
        <ChipLink
          key={c.id}
          href={hrefFor(c.id)}
          active={c.id === activeContributorId}
          testid={`contributor-chip-${c.id}`}
          label={c.name || t("contributorUnknown")}
          tone={c.tone}
        />
      ))}
    </nav>
  );
}

function ChipLink({
  href,
  active,
  testid,
  label,
  tone,
}: {
  href: string;
  active: boolean;
  testid: string;
  label: string;
  /** The person's contributor colour (DESIGN.md §2.4), as a 10px dot. */
  tone?: ContributorTone;
}) {
  return (
    <Link
      href={href}
      data-testid={testid}
      aria-current={active ? "true" : undefined}
      // scroll={false} so tapping a chip doesn't yank the caregiver back
      // to the top on a long timeline — this is a filter, not a navigation.
      scroll={false}
      className={cn(
        "touch-target inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-full border-[1.5px] px-4 text-base font-medium transition-colors",
        // Selected is inverted (forest fill, white text): unmistakable, not a tint.
        active
          ? "border-[var(--color-accent)] bg-[var(--color-accent)] text-[var(--color-text-inverse)]"
          : "border-[var(--color-border-control)] bg-[var(--color-surface)] text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]",
      )}
    >
      {tone && (
        <span
          aria-hidden="true"
          className={cn("h-2.5 w-2.5 shrink-0 rounded-full", active ? "bg-[var(--color-text-inverse)]" : CONTRIBUTOR_DOT[tone])}
        />
      )}
      {label}
    </Link>
  );
}
