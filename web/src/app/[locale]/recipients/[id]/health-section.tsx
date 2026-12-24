import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ChartLine, ChevronRight, CircleAlert, FileText, HeartPulse, Lock, Pill, Stethoscope, Syringe } from "lucide-react";
import { HealthAllergyBanner } from "@/components/ui/HealthAllergyBanner";
import { DoseList } from "@/components/ui/DoseList";
import type { ChartIndex } from "@/lib/charts";
import type { HealthOverview } from "@/lib/health";
import type { DoseView } from "@/lib/medication";
import { formatVisitDay } from "@/lib/visits";
import { RetryButton } from "./retry-button";

interface HealthSectionProps {
  locale: string;
  recipientId: string;
  /** null when the overview failed to load. */
  overview: HealthOverview | null;
  /** Today's doses; null when they failed to load. */
  doses: DoseView[] | null;
  workspaceId: string;
  viewerId: string;
  timezone: string;
  /** Doctor visits are the owner's alone (HRC-004). */
  isOwner: boolean;
  /** Viewers see the Grafik row only (PRD §6.12). */
  isViewer?: boolean;
  /** null when the chart index failed to load. */
  charts: ChartIndex | null;
}

/**
 * Kesehatan tab (docs/design/health-records.md §2, §6 mockup 27): the
 * allergy banner, then one row per health page: the card, the medication
 * schedule, the vaccine history, for the owner doctor visits, and charts.
 * Viewers get the charts row alone.
 */
export async function HealthSection({ locale, recipientId, overview, doses, workspaceId, viewerId, timezone, isOwner, isViewer = false, charts }: HealthSectionProps) {
  const t = await getTranslations({ locale, namespace: "health" });
  const base = `/${locale}/recipients/${recipientId}/health`;
  // Free: the rows stay tappable and lead to the locked pages.
  const locked = overview?.health_records_locked ? t("lockedChip") : undefined;
  const chartsRow = (
    <HealthRow
      href={`${base}/charts`}
      icon={<ChartLine size={22} aria-hidden="true" />}
      tone="bg-[var(--color-cat-learning-soft)] text-[var(--color-cat-learning-ink)]"
      title={t("chartsTitle")}
      detail={charts ? chartsDetail(charts, t) : t("chartsRowError")}
      testId="health-row-charts"
    />
  );

  if (isViewer) {
    return (
      <section aria-labelledby="health-heading" className="mt-4 space-y-4" data-testid="health-section">
        <h2 id="health-heading" className="sr-only">
          {t("tabHeading")}
        </h2>
        <ul className="card divide-y divide-[var(--color-border)] p-0">{chartsRow}</ul>
        <p className="flex items-start gap-2 text-base text-[var(--color-text-muted)]" data-testid="health-viewer-note">
          <Lock size={20} aria-hidden="true" className="mt-0.5 shrink-0" />
          {t("chartsViewerNote")}
        </p>
      </section>
    );
  }

  return (
    <section aria-labelledby="health-heading" className="mt-4 space-y-4" data-testid="health-section">
      <h2 id="health-heading" className="sr-only">
        {t("tabHeading")}
      </h2>

      {overview ? (
        <HealthAllergyBanner status={overview.allergy_status} allergies={overview.allergies} />
      ) : (
        <HealthLoadError label={t("loadError")} retry={t("retry")} />
      )}

      <ul className="card divide-y divide-[var(--color-border)] p-0">
        <HealthRow
          href={`${base}/card`}
          icon={<HeartPulse size={22} aria-hidden="true" />}
          tone="bg-[var(--color-error-soft)] text-[var(--color-error-ink)]"
          title={t("cardTitle")}
          detail={locked ? t("cardRowFreeDetail") : t("cardRowDetail")}
          testId="health-row-card"
        />
        <HealthRow
          href={`${base}/medications`}
          icon={<Pill size={22} aria-hidden="true" />}
          tone="bg-[var(--color-accent-soft)] text-[var(--color-accent-ink)]"
          title={t("medsTitle")}
          detail={overview ? medicationDetail(overview, t) : ""}
          locked={locked}
          testId="health-row-medications"
        />
        <HealthRow
          href={`${base}/vaccines`}
          icon={<Syringe size={22} aria-hidden="true" />}
          tone="bg-[var(--color-info-soft)] text-[var(--color-info-ink)]"
          title={t("vaccinesTitle")}
          detail={
            overview
              ? overview.vaccination_count > 0
                ? t("vaccinesCount", { n: overview.vaccination_count })
                : t("vaccinesNone")
              : ""
          }
          locked={locked}
          testId="health-row-vaccines"
        />
        {isOwner && (
          <HealthRow
            href={`${base}/visits`}
            icon={<Stethoscope size={22} aria-hidden="true" />}
            tone="bg-[var(--color-success-soft)] text-[var(--color-success-ink)]"
            title={t("visitsTitle")}
            detail={overview?.visits ? visitsDetail(overview.visits, locale, t) : ""}
            locked={locked}
            testId="health-row-visits"
          />
        )}
        {chartsRow}
      </ul>

      {isOwner && (
        <Link href={`${base}/summary`} data-testid="health-summary" className="btn-base btn-secondary touch-target w-full text-base">
          {locked ? <Lock size={20} aria-hidden="true" /> : <FileText size={20} aria-hidden="true" />}
          {t("summaryTitle")}
        </Link>
      )}

      {(doses === null || doses.length > 0) && (
        <section aria-labelledby="health-doses-heading" className="space-y-3" data-testid="health-doses">
          <h3 id="health-doses-heading" className="text-base font-semibold text-[var(--color-text)]">
            {t("todayDoses")}
          </h3>
          {doses === null ? (
            <HealthLoadError label={t("dosesLoadError")} retry={t("retry")} />
          ) : (
            <DoseList
              doses={doses}
              workspaceId={workspaceId}
              recipientId={recipientId}
              viewerId={viewerId}
              timezone={timezone}
              canRecord
            />
          )}
        </section>
      )}
    </section>
  );
}

/** "2 dari 4 dosis tercatat hari ini" (step 2 mockup 14). */
function medicationDetail(overview: HealthOverview, t: (key: string, values?: Record<string, number>) => string): string {
  const m = overview.medication;
  if (m.doses_today > 0) return t("medsRowToday", { recorded: m.recorded_today, total: m.doses_today });
  return m.active_plans > 0 ? t("medsRowNoDoses") : t("medsRowNone");
}

/** "Tekanan darah, berat badan": the first two metrics with data. */
function chartsDetail(charts: ChartIndex, t: (key: string) => string): string {
  if (charts.metrics.length === 0) return t("chartsRowNone");
  const names = charts.metrics.slice(0, 2).map((m) => t(`chartRowName.${m.metric}`)).join(", ");
  return names.charAt(0).toUpperCase() + names.slice(1);
}

/** "Kontrol berikutnya 29 Des 2026", "3 kunjungan" or "Belum ada catatan". */
function visitsDetail(
  v: NonNullable<HealthOverview["visits"]>,
  locale: string,
  t: (key: string, values?: Record<string, string | number>) => string
): string {
  if (v.next_checkup_on) return t("visitsRowNext", { date: formatVisitDay(v.next_checkup_on, locale) });
  return v.count > 0 ? t("visitsRowCount", { n: v.count }) : t("visitsRowNone");
}

/**
 * Shown whenever health data could not be loaded. Never falls back to an
 * empty card: "no allergies" would be dangerous (RFC §21.4).
 */
export function HealthLoadError({ label, retry }: { label: string; retry: string }) {
  return (
    <div role="alert" data-testid="health-load-error" className="card space-y-3">
      <p className="flex items-start gap-2 text-base text-[var(--color-error-ink)]">
        <CircleAlert size={22} aria-hidden="true" className="mt-0.5 shrink-0" />
        {label}
      </p>
      <RetryButton label={retry} />
    </div>
  );
}

function HealthRow({
  href,
  icon,
  tone,
  title,
  detail,
  locked,
  testId,
}: {
  href: string;
  icon: React.ReactNode;
  tone: string;
  title: string;
  detail: string;
  /** Chip text when the plan does not include this page; replaces the detail. */
  locked?: string;
  testId: string;
}) {
  return (
    <li>
      <Link
        href={href}
        data-testid={testId}
        className="flex min-h-[72px] items-center gap-3 px-4 py-3 transition-colors hover:bg-[var(--color-surface-hover)]"
      >
        <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-lg ${tone}`}>{icon}</span>
        <span className="min-w-0 flex-1">
          <span className="block text-base font-semibold text-[var(--color-text)]">{title}</span>
          {locked ? (
            <span
              data-testid="health-row-locked"
              className="mt-1 inline-flex items-center gap-1 rounded-[var(--radius-md)] bg-[var(--color-warning-soft)] px-2.5 py-0.5 text-base font-semibold text-[var(--color-warning-ink)]"
            >
              <Lock size={14} aria-hidden="true" />
              {locked}
            </span>
          ) : (
            detail && <span className="block text-base text-[var(--color-text-muted)]">{detail}</span>
          )}
        </span>
        <ChevronRight size={20} aria-hidden="true" className="shrink-0 text-[var(--color-text-muted)]" />
      </Link>
    </li>
  );
}
