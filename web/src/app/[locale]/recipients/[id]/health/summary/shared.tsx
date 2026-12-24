import { HealthLocked } from "@/components/ui/HealthLocked";
import { PLAN_LIMITS, type Plan } from "@/lib/constants.generated";

/** The plan's limits, or undefined for an unknown plan (the API decides). */
export function summaryLimits(plan: string) {
  return (PLAN_LIMITS as Record<string, (typeof PLAN_LIMITS)[Plan] | undefined>)[plan];
}

export function SummaryLocked({ t }: { t: (key: string) => string }) {
  return <HealthLocked title={t("summaryLockedTitle")} body={t("summaryLockedBody")} hint={t("summaryLockedHint")} testId="summary-locked" />;
}
