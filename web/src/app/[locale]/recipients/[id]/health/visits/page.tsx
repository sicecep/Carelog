import { getTranslations } from "next-intl/server";
import { CalendarCheck } from "lucide-react";
import { AppHeader } from "@/components/ui/AppHeader";
import { VisitList } from "@/components/ui/VisitList";
import { dayInTimezone } from "@/lib/day";
import { healthApi, type HealthOverview } from "@/lib/health";
import { formatVisitDay, visitsApi, type Visit } from "@/lib/visits";
import { HealthLoadError } from "../../health-section";
import { isUpgradeRequired, loadHealthPage } from "../load";
import { HealthLocked } from "@/components/ui/HealthLocked";
import { healthRecordsLocked } from "@/lib/plan-gates";

interface VisitsPageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** Kunjungan dokter (docs/design/health-records.md §5, mockup 16). Owner only. */
export default async function VisitsPage({ params }: VisitsPageProps) {
  const { locale, id } = await params;
  const t = await getTranslations({ locale, namespace: "health" });
  const ctx = await loadHealthPage(locale, id, { ownerOnly: true });

  let visits: Visit[] | null = null;
  let overview: HealthOverview | null = null;
  // Free has no health records: the locked card, without asking the API.
  let locked = ctx !== "failed" && healthRecordsLocked(ctx.plan);
  if (ctx !== "failed" && !locked) {
    const [listRes, overviewRes] = await Promise.allSettled([
      visitsApi.list(ctx.workspaceId, id, ctx.forwarded),
      healthApi.overview(ctx.workspaceId, id, ctx.forwarded),
    ]);
    if (listRes.status === "fulfilled") visits = listRes.value.data ?? [];
    else if (isUpgradeRequired(listRes.reason)) locked = true;
    if (overviewRes.status === "fulfilled") overview = overviewRes.value.data;
  }
  const next = overview?.visits?.next_checkup_on;
  // The doctor of the visit that set the next check-up, when there is one.
  const nextDoctor = next ? visits?.find((v) => v.next_visit_on === next)?.doctor : undefined;

  return (
    <div className="min-h-screen bg-[var(--color-bg)] pb-20 md:pb-0">
      <AppHeader
        locale={locale}
        backHref={`/${locale}/recipients/${id}?tab=health`}
        backLabel={t("backToHealth")}
        title={t("visitsTitle")}
      />
      <main className="mx-auto max-w-2xl space-y-4 px-4 py-6 pb-28 sm:px-6">
        {locked ? (
          <HealthLocked title={t("visitsLockedTitle")} body={t("visitsLockedBody")} hint={t("lockedHint")} testId="health-locked-visits" />
        ) : ctx === "failed" || visits === null ? (
          <HealthLoadError label={t("visitsLoadError")} retry={t("retry")} />
        ) : (
          <>
            {next && (
              <div
                className="flex items-center gap-3 rounded-[var(--radius-lg)] bg-[var(--color-success-soft)] p-4 text-[var(--color-success-ink)]"
                data-testid="visit-next"
              >
                <CalendarCheck size={28} aria-hidden="true" className="shrink-0" />
                <p className="text-base">
                  <span className="block font-semibold">{t("visitNext")}</span>
                  {formatVisitDay(next, locale, true)}
                  {nextDoctor && <span className="block">{nextDoctor}</span>}
                </p>
              </div>
            )}
            <VisitList
              visits={visits}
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
