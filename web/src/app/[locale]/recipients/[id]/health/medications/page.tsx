import { getTranslations } from "next-intl/server";
import { AppHeader } from "@/components/ui/AppHeader";
import { MedicationPlanList } from "@/components/ui/MedicationPlanList";
import { dayInTimezone } from "@/lib/day";
import { healthApi, type HealthOverview } from "@/lib/health";
import { medicationApi, type MedicationPlan } from "@/lib/medication";
import { HealthLoadError } from "../../health-section";
import { loadHealthPage } from "../load";

interface MedicationsPageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** Jadwal obat (PRD §6.12 HRC-002, step 2 mockup 11). */
export default async function MedicationsPage({ params }: MedicationsPageProps) {
  const { locale, id } = await params;
  const t = await getTranslations({ locale, namespace: "health" });
  const ctx = await loadHealthPage(locale, id);

  let plans: MedicationPlan[] | null = null;
  let overview: HealthOverview | null = null;
  if (ctx !== "failed") {
    const [listRes, overviewRes] = await Promise.allSettled([
      medicationApi.plans(ctx.workspaceId, id, ctx.forwarded),
      // Only the owner needs consent_required.
      ctx.role === "owner" ? healthApi.overview(ctx.workspaceId, id, ctx.forwarded) : Promise.resolve({ data: null }),
    ]);
    if (listRes.status === "fulfilled") plans = listRes.value.data ?? [];
    if (overviewRes.status === "fulfilled") overview = overviewRes.value.data;
  }

  return (
    <div className="min-h-screen bg-[var(--color-bg)] pb-20 md:pb-0">
      <AppHeader
        locale={locale}
        backHref={`/${locale}/recipients/${id}?tab=health`}
        backLabel={t("backToHealth")}
        title={t("medsTitle")}
      />
      <main className="mx-auto max-w-2xl space-y-4 px-4 py-6 pb-28 sm:px-6">
        {ctx === "failed" || plans === null ? (
          <HealthLoadError label={t("medsLoadError")} retry={t("retry")} />
        ) : (
          <>
            <p className="text-base text-[var(--color-text-muted)]">{t("medsIntro", { name: ctx.recipientName })}</p>
            <MedicationPlanList
              plans={plans}
              canEdit={ctx.role === "owner"}
              workspaceId={ctx.workspaceId}
              recipientId={id}
              recipientName={ctx.recipientName}
              today={dayInTimezone(new Date(), ctx.timezone)}
              consentRequired={overview?.consent_required ?? true}
            />
          </>
        )}
      </main>
    </div>
  );
}
