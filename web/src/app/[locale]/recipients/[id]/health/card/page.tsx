import { getTranslations } from "next-intl/server";
import { AppHeader } from "@/components/ui/AppHeader";
import { HealthCardView } from "@/components/ui/HealthCardView";
import { HealthCardEditButton } from "@/components/ui/HealthCardSheet";
import { healthApi, type HealthOverview, type StoredHealthCard } from "@/lib/health";
import { HealthLoadError } from "../../health-section";
import { loadHealthPage } from "../load";
import { healthRecordsLocked } from "@/lib/plan-gates";

interface HealthCardPageProps {
  params: Promise<{ locale: string; id: string }>;
}

/** Kartu kesehatan (docs/design/health-records.md §3, mockup 2). */
export default async function HealthCardPage({ params }: HealthCardPageProps) {
  const { locale, id } = await params;
  const t = await getTranslations({ locale, namespace: "health" });
  const ctx = await loadHealthPage(locale, id);

  let card: StoredHealthCard | null = null;
  let overview: HealthOverview | null = null;
  let cardFailed = ctx === "failed";
  if (ctx !== "failed") {
    const [cardRes, overviewRes] = await Promise.allSettled([
      healthApi.card(ctx.workspaceId, id, ctx.forwarded),
      healthApi.overview(ctx.workspaceId, id, ctx.forwarded),
    ]);
    if (cardRes.status === "fulfilled") card = cardRes.value.data;
    else cardFailed = true;
    if (overviewRes.status === "fulfilled") overview = overviewRes.value.data;
  }

  // Free: allergies and contacts only (the API also marks the card locked).
  const locked = Boolean(card?.locked) || (ctx !== "failed" && healthRecordsLocked(ctx.plan));

  return (
    <div className="min-h-screen bg-[var(--color-bg)] pb-20 md:pb-0">
      <AppHeader
        locale={locale}
        backHref={`/${locale}/recipients/${id}?tab=health`}
        backLabel={t("backToHealth")}
        title={t("cardTitle")}
      />
      <main className="mx-auto max-w-2xl space-y-4 px-4 py-6 pb-28 sm:px-6">
        {ctx === "failed" || cardFailed ? (
          // Never an empty card: "no allergies" would be dangerous.
          <HealthLoadError label={t("loadError")} retry={t("retry")} />
        ) : (
          <>
            <HealthCardView card={card} updatedAt={card?.updated_at} owner={overview?.owner} timezone={ctx.timezone} locked={locked} />
            {ctx.role === "owner" ? (
              <HealthCardEditButton
                workspaceId={ctx.workspaceId}
                recipientId={id}
                recipientName={ctx.recipientName}
                card={card}
                locked={locked}
                // Unknown (overview failed) asks again; accepting twice is harmless.
                consentRequired={overview?.consent_required ?? true}
              />
            ) : (
              <p className="text-base text-[var(--color-text-muted)]" data-testid="health-card-caregiver-note">
                {t("caregiverNote")}
              </p>
            )}
          </>
        )}
      </main>
    </div>
  );
}
