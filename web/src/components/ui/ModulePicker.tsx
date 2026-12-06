"use client";

import { useTranslations } from "next-intl";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { MODULES, type Module } from "@/lib/constants.generated";
import { categoryStyle } from "@/components/ui/CategoryIcon";

interface ModulePickerProps {
  value: Module[];
  onChange: (next: Module[]) => void;
  /** Accessible name of the group. */
  label: string;
  /** Id of an error message describing the group, when there is one. */
  errorId?: string;
}

/**
 * Every module as a pastel tile in the Catat cepat style (3 columns;
 * invite-and-edit.md §2.3): selected = 2px accent ring and a check. Any
 * module may be enabled for any care type; the enabled set decides which
 * categories a caregiver can log. Shared by onboarding and the edit sheet.
 */
export function ModulePicker({ value, onChange, label, errorId }: ModulePickerProps) {
  const t = useTranslations("onboarding.modules");

  const toggle = (module: Module) => {
    const next = value.includes(module) ? value.filter((m) => m !== module) : [...value, module];
    // Keep the canonical order so saved lists compare and display stably.
    onChange(MODULES.filter((m) => next.includes(m)));
  };

  return (
    <div
      className="grid grid-cols-3 gap-2 sm:grid-cols-4"
      role="group"
      aria-label={label}
      aria-describedby={errorId}
      data-testid="module-picker"
    >
      {MODULES.map((module) => {
        const on = value.includes(module);
        const { icon: Icon, soft, ink } = categoryStyle(module);
        return (
          <button
            key={module}
            type="button"
            aria-pressed={on}
            onClick={() => toggle(module)}
            data-testid={`module-${module}`}
            className={cn(
              "relative flex min-h-21 flex-col items-center justify-center gap-1.5 rounded-lg px-1 py-2 text-center transition-transform duration-[120ms] active:scale-[0.97]",
              soft,
              on && "ring-2 ring-[var(--color-accent)] ring-inset"
            )}
          >
            {on && (
              <span className="absolute top-1.5 right-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-[var(--color-accent)] text-[var(--color-text-inverse)]">
                <Check size={13} aria-hidden="true" />
              </span>
            )}
            <Icon size={24} aria-hidden="true" className={ink} />
            <span className="text-base leading-tight font-semibold wrap-anywhere text-[var(--color-text)]">{t(module)}</span>
          </button>
        );
      })}
    </div>
  );
}
