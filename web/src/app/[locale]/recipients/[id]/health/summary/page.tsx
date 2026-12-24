import { getTranslations } from "next-intl/server";
import { AppHeader } from "@/components/ui/AppHeader";
import { SummaryForm } from "@/components/ui/SummaryForm";
import { dayInTimezone } from "@/lib/day";
import { HealthLoadError } from "../../health-section";
import { loadHealthPage } from "../load";
import { SummaryLocked, summaryLimits } from "./shared";

interface SummaryPageProps {
  params: Promise<{ locale: string; id: string }>;
}

/**
 * Ringkasan untuk dokter (docs/design/health-records.md §6, mockup 28).
 * Owner only; Free sees the locked card and no form.
 */
export default async function SummaryPage({ params }: SummaryPageProps) {
  const { locale, id } = await params;
  const t = await getTranslations({ locale, namespace: "health" });
  const ctx = await loadHealthPage(locale, id, { ownerOnly: true });
  const limits = ctx !== "failed" ? summaryLimits(ctx.plan) : undefined;

  return (
    <div className="min-h-screen bg-[var(--color-bg)] pb-20 md:pb-0">
      <AppHeader locale={locale} backHref={`/${locale}/recipients/${id}?tab=health`} backLabel={t("backToHealth")} title={t("summaryTitle")} />
      <main className="mx-auto max-w-2xl space-y-4 px-4 py-6 pb-28 sm:px-6" data-testid="summary-page">
        {ctx === "failed" ? (
          <HealthLoadError label={t("summaryLoadError")} retry={t("retry")} />
        ) : limits && !limits.healthSummary ? (
          <SummaryLocked t={t} />
        ) : (
          <SummaryForm
            locale={locale}
            recipientId={id}
            today={dayInTimezone(new Date(), ctx.timezone)}
            timezone={ctx.timezone}
            historyDays={limits?.historyDays ?? null}
          />
        )}
      </main>
    </div>
  );
}
