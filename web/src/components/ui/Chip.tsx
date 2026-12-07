"use client";

import { forwardRef, ButtonHTMLAttributes } from "react";
import { cn } from "@/lib/utils";
import { Baby, Check, HeartPulse, UserRound, UsersRound, type LucideIcon } from "lucide-react";

type CareTypeId = "infant" | "child" | "elderly" | "patient";

export interface CareTypeChipProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "onSelect"> {
  type: CareTypeId;
  selected: boolean;
  onSelect: (type: CareTypeId) => void;
  /** Scoped to the `onboarding` namespace: `careTypeName.<type>`, `careTypeAge.<type>`. */
  t: (key: string) => string;
}

// One pastel per care type (brand v2 onboarding §3.2), same family as the
// Catat cepat tiles.
const STYLES: Record<CareTypeId, { icon: LucideIcon; soft: string; ink: string }> = {
  infant: { icon: Baby, soft: "bg-[var(--color-highlight-soft)]", ink: "text-[var(--color-highlight-ink)]" },
  child: { icon: UserRound, soft: "bg-[var(--color-contrib-c1-soft)]", ink: "text-[var(--color-contrib-c1-ink)]" },
  elderly: { icon: UsersRound, soft: "bg-[var(--color-lavender-soft)]", ink: "text-[var(--color-lavender-ink)]" },
  patient: { icon: HeartPulse, soft: "bg-[var(--color-accent-soft)]", ink: "text-[var(--color-accent-ink)]" },
};

/** A care-type tile: icon, name and age range; selected = 2px accent ring + check. */
export const CareTypeChip = forwardRef<HTMLButtonElement, CareTypeChipProps>(
  ({ type, selected, onSelect, t, className, ...props }, ref) => {
    const { icon: Icon, soft, ink } = STYLES[type];

    return (
      <button
        ref={ref}
        type="button"
        role="radio"
        aria-checked={selected}
        onClick={() => onSelect(type)}
        data-testid={`care-type-${type}`}
        className={cn(
          "relative flex min-h-28 flex-col items-start justify-center gap-0.5 rounded-xl px-3.5 py-3 text-left transition-transform duration-[120ms] active:scale-[0.98]",
          soft,
          selected && "ring-2 ring-[var(--color-accent)] ring-inset",
          className
        )}
        {...props}
      >
        <Icon size={26} aria-hidden="true" className={cn("mb-1", ink)} />
        <span className="text-base font-semibold text-[var(--color-text)]">{t(`careTypeName.${type}`)}</span>
        <span className="text-base text-[var(--color-text-muted)]">{t(`careTypeAge.${type}`)}</span>
        {selected && (
          <span className="absolute top-2.5 right-2.5 flex h-6 w-6 items-center justify-center rounded-full bg-[var(--color-accent)] text-[var(--color-text-inverse)]">
            <Check size={15} aria-hidden="true" />
          </span>
        )}
      </button>
    );
  }
);

CareTypeChip.displayName = "CareTypeChip";
