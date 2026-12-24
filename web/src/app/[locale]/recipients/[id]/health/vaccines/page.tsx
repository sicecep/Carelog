import { getTranslations } from "next-intl/server";
import { AppHeader } from "@/components/ui/AppHeader";
import { VaccineList } from "@/components/ui/VaccineList";
import { dayInTimezone } from "@/lib/day";
import { healthApi, type HealthOverview, type Vaccination } from "@/lib/health";
import { HealthLoadError } from "../../health-section";
import { isUpgradeRequired, loadHealthPage } from "../load";
import { HealthLocked } from "@/components/ui/HealthLocked";
import { healthRecordsLocked } from "@/lib/plan-gates";

interface VaccinesPageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** Riwayat vaksin (docs/design/health-records.md §4, mockup 6). */
export default async function VaccinesPage({ params }: VaccinesPageProps) {
  const { locale, id } = await params;
  const t = await getTranslations({ locale, namespace: "health" });
  const ctx = await loadHealthPage(locale, id);

  let vaccinations: Vaccination[] | null = null;
  let overview: HealthOverview | null = null;
  // Free has no health records: the locked card, without asking the API.
  let locked = ctx !== "failed" && healthRecordsLocked(ctx.plan);
  if (ctx !== "failed" && !locked) {
    const [listRes, overviewRes] = await Promise.allSettled([
      healthApi.vaccinations(ctx.workspaceId, id, ctx.forwarded),
      // Only the owner needs consent_required.
      ctx.role === "owner" ? healthApi.overview(ctx.workspaceId, id, ctx.forwarded) : Promise.resolve({ data: null }),
    ]);
    if (listRes.status === "fulfilled") vaccinations = listRes.value.data ?? [];
    else if (isUpgradeRequired(listRes.reason)) locked = true;
    if (overviewRes.status === "fulfilled") overview = overviewRes.value.data;
  }

  return (
    <div className="min-h-screen bg-[var(--color-bg)] pb-20 md:pb-0">
      <AppHeader
        locale={locale}
        backHref={`/${locale}/recipients/${id}?tab=health`}
        backLabel={t("backToHealth")}
        title={t("vaccinesTitle")}
      />
      <main className="mx-auto max-w-2xl space-y-4 px-4 py-6 pb-28 sm:px-6">
        {locked ? (
          <HealthLocked title={t("vaccinesLockedTitle")} body={t("vaccinesLockedBody")} hint={t("lockedHint")} testId="health-locked-vaccines" />
        ) : ctx === "failed" || vaccinations === null ? (
          <HealthLoadError label={t("vaccinesLoadError")} retry={t("retry")} />
        ) : (
          <>
            <p className="text-base text-[var(--color-text-muted)]">{t("vaccinesIntro", { name: ctx.recipientName })}</p>
            <VaccineList
              vaccinations={vaccinations}
              canEdit={ctx.role === "owner"}
              workspaceId={ctx.workspaceId}
              recipientId={id}
              recipientName={ctx.recipientName}
              birthDate={ctx.recipient.date_of_birth || undefined}
              today={dayInTimezone(new Date(), ctx.timezone)}
              consentRequired={overview?.consent_required ?? true}
            />
          </>
        )}
      </main>
    </div>
  );
}
