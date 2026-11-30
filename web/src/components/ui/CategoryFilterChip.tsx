import Link from "next/link";
import { X } from "lucide-react";
import { categoryStyle } from "@/components/ui/CategoryIcon";

/**
 * The active category filter on the recipient Linimasa (`?category=`).
 *
 * Shown only while a filter is set: the owner Hari Ini tiles link here
 * already filtered (hari-ini-pengelola.md §1.6). The whole chip is the
 * clear link, so the way back to every entry is one 56px tap, and a
 * plain link keeps back/reload/shared URLs consistent with the filter.
 */
export function CategoryFilterChip({
  category,
  label,
  clearHref,
  clearLabel,
}: {
  category: string;
  /** e.g. "Menampilkan: Makan". */
  label: string;
  /** The same page without `?category=`. */
  clearHref: string;
  /** Screen-reader label, e.g. "Hapus filter Makan". */
  clearLabel: string;
}) {
  const { icon: Icon, soft, ink } = categoryStyle(category);
  return (
    <Link
      href={clearHref}
      scroll={false}
      aria-label={clearLabel}
      data-testid="category-filter-clear"
      className={`touch-target inline-flex max-w-full items-center gap-2 rounded-full pr-2 pl-4 text-base font-medium text-[var(--color-text)] ${soft}`}
    >
      <Icon size={20} aria-hidden="true" className={`shrink-0 ${ink}`} />
      <span className="truncate">{label}</span>
      <span
        aria-hidden="true"
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--color-surface)] text-[var(--color-text)]"
      >
        <X size={18} />
      </span>
    </Link>
  );
}
