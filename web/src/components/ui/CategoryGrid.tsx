"use client";

import { useTranslations } from "next-intl";
import { type LogCategory, type Module } from "@/lib/constants.generated";
import { CATEGORY_ORDER, categoryStyle } from "@/components/ui/CategoryIcon";

interface CategoryGridProps {
  onSelect: (category: LogCategory) => void;
  /** The recipient's enabled modules: only these categories are offered. */
  modules: readonly Module[];
}

// One button per LOG-002.1 category, in PRD order. Every module has a button;
// the recipient's enabled modules decide which ones show. Brand v2
// (docs/design/logging-sheet.md §0): 3 columns of square pastel tiles, the
// same look as the Hari Ini quick-log tiles.
export function CategoryGrid({ onSelect, modules }: CategoryGridProps) {
  const t = useTranslations("reports.categories");
  // A recipient saved before modules existed has none; offer everything
  // rather than an empty sheet.
  const visible =
    modules.length === 0 ? CATEGORY_ORDER : CATEGORY_ORDER.filter((id) => modules.includes(id));

  return (
    <div className="grid grid-cols-3 gap-3 sm:grid-cols-4" role="group">
      {visible.map((id) => {
        const { icon: Icon, soft, ink } = categoryStyle(id);
        return (
          <button
            key={id}
            type="button"
            onClick={() => onSelect(id)}
            data-testid={`log-category-${id}`}
            className={`flex min-h-24 flex-col items-center justify-center gap-2 rounded-lg px-1 py-3 text-center transition-transform duration-[120ms] active:scale-[0.97] ${soft}`}
          >
            <Icon size={26} aria-hidden="true" className={ink} />
            <span className="text-base leading-tight font-semibold wrap-anywhere text-[var(--color-text)]">{t(id)}</span>
          </button>
        );
      })}
    </div>
  );
}
