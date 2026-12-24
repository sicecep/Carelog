import { Lock } from "lucide-react";
import { PLAN_LIMITS, type Plan } from "@/lib/constants.generated";

/** The plan's limits, or undefined for an unknown plan (the API decides). */
export function summaryLimits(plan: string) {
  return (PLAN_LIMITS as Record<string, (typeof PLAN_LIMITS)[Plan] | undefined>)[plan];
}

export function SummaryLocked({ t }: { t: (key: string) => string }) {
  return (
    <section className="card space-y-2" data-testid="summary-locked">
      <span className="mb-1 inline-flex h-11 w-11 items-center justify-center rounded-[var(--radius-md)] bg-[var(--color-warning-soft)] text-[var(--color-warning-ink)]">
        <Lock size={22} aria-hidden="true" />
      </span>
      <h2 className="font-heading text-lg font-semibold text-[var(--color-text)]">{t("summaryLockedTitle")}</h2>
      <p className="text-base text-[var(--color-text)]">{t("summaryLockedBody")}</p>
      <p className="text-base text-[var(--color-text-muted)]">{t("summaryLockedHint")}</p>
    </section>
  );
}
