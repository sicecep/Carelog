import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ChartLine, Check, Info, Lock } from "lucide-react";
import { AppHeader } from "@/components/ui/AppHeader";
import { ChartList, type ChartListRow } from "@/components/ui/ChartList";
import { HealthChart } from "@/components/ui/HealthChart";
import { AddMeasurement } from "@/components/ui/MeasurementSheet";
import { dayInTimezone } from "@/lib/day";
import { healthApi } from "@/lib/health";
import { formatVisitDay } from "@/lib/visits";
import type { ChartMetric } from "@/lib/constants.generated";
import {
  CHART_DAY_RANGES,
  chartsApi,
  formatChartValue,
  formatPointWhen,
  isChartMetric,
  isGrowthMetric,
  summarizeMeasurementDelete,
  type ChartIndex,
  type ChartPoint,
  type ChartRange,
  type ChartSeries,
} from "@/lib/charts";
import { cn } from "@/lib/utils";
import { HealthLoadError } from "../../health-section";
import { loadHealthPage } from "../load";

interface ChartsPageProps {
  params: Promise<{ locale: string; id: string }>;
  searchParams: Promise<{ metric?: string; range?: string }>;
}

/**
 * Grafik (docs/design/health-records.md §6, mockups 23–26). Every role reads
 * it; the owner also adds and deletes weighings.
 */
export default async function ChartsPage({ params, searchParams }: ChartsPageProps) {
  const { locale, id } = await params;
  const query = await searchParams;
  const t = await getTranslations({ locale, namespace: "health" });
  const ctx = await loadHealthPage(locale, id, { allowViewer: true });
  const isOwner = ctx !== "failed" && ctx.role === "owner";

  let index: ChartIndex | null = null;
  if (ctx !== "failed") {
    index = await chartsApi
      .index(ctx.workspaceId, id, ctx.forwarded)
      .then((r) => r.data)
      .catch(() => null);
  }

  // The metric in the URL, else the first with data. Any valid metric may be
  // asked for, so the owner can open an empty height chart to add to it.
  const metric: ChartMetric | null = isChartMetric(query.metric) ? query.metric : (index?.metrics[0]?.metric ?? null);
  const growth = metric !== null && isGrowthMetric(metric);
  const locked = new Set(index?.locked_ranges ?? []);
  const wanted = query.range as ChartRange | undefined;
  const range: ChartRange =
    wanted && (CHART_DAY_RANGES.includes(wanted) || (wanted === "all" && growth)) && !locked.has(wanted) ? wanted : "7";

  let series: ChartSeries | null = null;
  let consentRequired = true;
  let allWeights: ChartPoint[] = [];
  let allHeights: ChartPoint[] = [];
  if (ctx !== "failed" && index && metric) {
    const [seriesRes, overviewRes, weightsRes, heightsRes] = await Promise.allSettled([
      chartsApi.points(ctx.workspaceId, id, metric, range, ctx.forwarded),
      isOwner ? healthApi.overview(ctx.workspaceId, id, ctx.forwarded) : Promise.resolve({ data: null }),
      // Every weighing, so a delete can say where the profile value goes.
      isOwner && growth ? chartsApi.points(ctx.workspaceId, id, "weight", "all", ctx.forwarded) : Promise.resolve({ data: null }),
      isOwner && growth ? chartsApi.points(ctx.workspaceId, id, "height", "all", ctx.forwarded) : Promise.resolve({ data: null }),
    ]);
    if (seriesRes.status === "fulfilled") series = seriesRes.value.data;
    if (overviewRes.status === "fulfilled") consentRequired = overviewRes.value.data?.consent_required ?? true;
    if (weightsRes.status === "fulfilled") allWeights = weightsRes.value.data?.points ?? [];
    if (heightsRes.status === "fulfilled") allHeights = heightsRes.value.data?.points ?? [];
  }

  const timezone = ctx !== "failed" ? ctx.timezone : "Asia/Jakarta";
  const who = (p: ChartPoint) => (ctx !== "failed" && p.logged_by === ctx.userId ? t("chartYou") : p.logged_by_name.split(" ")[0] || t("chartSomeone"));
  const valueText = (p: ChartPoint) => `${formatChartValue(metric!, p.values, locale)} ${series?.unit ?? ""}`.trim();
  const metaText = (p: ChartPoint) =>
    [formatPointWhen(p, locale, timezone), p.source === "measurement" ? t("chartMeasuredTag") : null, who(p)].filter(Boolean).join(" · ");
  const deleteBody = (p: ChartPoint): string | undefined => {
    if (!isOwner || p.source !== "measurement") return undefined;
    const s = summarizeMeasurementDelete(p.id, allWeights, allHeights, timezone);
    if (!s) return undefined;
    const n = new Intl.NumberFormat(locale === "en" ? "en-GB" : "id-ID", { maximumFractionDigits: 2 });
    const parts = [s.weight !== undefined ? `${n.format(s.weight)} kg` : null, s.height !== undefined ? `${n.format(s.height)} cm` : null].filter(Boolean);
    const lines = [t("measurementDeleteBody", { values: parts.join(t("and")), date: formatVisitDay(s.measured_on, locale) })];
    const back = (fallback: MeasurementFallback, key: "measurementDeleteWeightBack" | "measurementDeleteHeightBack", unit: string) => {
      if (fallback === undefined) return;
      lines.push(
        fallback === null
          ? t(key === "measurementDeleteWeightBack" ? "measurementDeleteWeightKeeps" : "measurementDeleteHeightKeeps")
          : t(key, { value: `${n.format(fallback.value)} ${unit}`, date: formatVisitDay(fallback.day, locale) })
      );
    };
    back(s.weightFallback, "measurementDeleteWeightBack", "kg");
    back(s.heightFallback, "measurementDeleteHeightBack", "cm");
    return lines.join(" ");
  };

  const href = (m: ChartMetric, r: ChartRange) => `/${locale}/recipients/${id}/health/charts?metric=${m}&range=${r}`;
  const points = series?.points ?? [];
  const rangeLabel = t(`chartRange.${range}`);
  const metricsShown: ChartMetric[] = index ? index.metrics.map((m) => m.metric) : [];
  if (metric && !metricsShown.includes(metric)) metricsShown.push(metric);
  const rows: ChartListRow[] = [...points].reverse().map((p) => ({ id: p.id, value: valueText(p), meta: metaText(p), deleteBody: deleteBody(p) }));
  const first = points[0];
  const last = points[points.length - 1];
  const axisDay = (p: ChartPoint) => formatPointWhen({ ...p, date_only: true }, locale, timezone).replace(/ \d{4}$/, range === "all" ? "$&" : "");

  return (
    <div className="min-h-screen bg-[var(--color-bg)] pb-20 md:pb-0">
      <AppHeader locale={locale} backHref={`/${locale}/recipients/${id}?tab=health`} backLabel={t("backToHealth")} title={t("chartsTitle")} />
      <main className="mx-auto max-w-2xl space-y-4 px-4 py-6 pb-28 sm:px-6" data-testid="charts-page">
        {ctx === "failed" || index === null || (metric && series === null) ? (
          <HealthLoadError label={t("chartsLoadError")} retry={t("retry")} />
        ) : !metric ? (
          <div className="card text-center" data-testid="charts-empty">
            <ChartLine size={36} aria-hidden="true" className="mx-auto mb-2 text-[var(--color-text-muted)]" />
            <p className="text-base font-semibold text-[var(--color-text)]">{t("chartsEmpty")}</p>
            <p className="mt-1 text-base text-[var(--color-text-muted)]">{t("chartsEmptyHint")}</p>
          </div>
        ) : (
          <>
            <nav aria-label={t("chartMetricsLabel")} className="flex flex-wrap gap-2">
              {metricsShown.map((m) => (
                <Link
                  key={m}
                  href={href(m, range === "all" && !isGrowthMetric(m) ? "7" : range)}
                  aria-current={m === metric ? "page" : undefined}
                  data-testid={`chart-metric-${m}`}
                  className={cn("chip chip-sm flex-row text-base", m === metric && "chip-selected font-semibold text-[var(--color-accent-ink)]")}
                >
                  {m === metric && <Check size={18} aria-hidden="true" />}
                  {t(`chartMetric.${m}`)}
                </Link>
              ))}
            </nav>

            <nav aria-label={t("chartRangesLabel")} className="flex rounded-[var(--radius-lg)] bg-[var(--color-surface-hover)] p-1">
              {[...CHART_DAY_RANGES, ...(growth ? (["all"] as ChartRange[]) : [])].map((r) => {
                const cls = "flex min-h-[48px] flex-1 items-center justify-center gap-1 rounded-[var(--radius-md)] text-base";
                if (locked.has(r)) {
                  return (
                    <span key={r} aria-disabled="true" data-testid={`chart-range-${r}`} className={cn(cls, "text-[var(--color-text-muted)]")}>
                      <Lock size={16} aria-hidden="true" />
                      {t(`chartRange.${r}`)}
                      <span className="sr-only">, {t("chartPlanStarter")}</span>
                    </span>
                  );
                }
                return (
                  <Link
                    key={r}
                    href={href(metric, r)}
                    aria-current={r === range ? "page" : undefined}
                    data-testid={`chart-range-${r}`}
                    className={cn(
                      cls,
                      r === range
                        ? "bg-[var(--color-surface)] font-semibold text-[var(--color-text)] shadow-sm"
                        : "text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
                    )}
                  >
                    {t(`chartRange.${r}`)}
                  </Link>
                );
              })}
            </nav>

            {locked.size > 0 && (
              <p className="flex items-start gap-2.5 rounded-[var(--radius-lg)] bg-[var(--color-warning-soft)] px-3.5 py-3 text-base text-[var(--color-warning-ink)]" data-testid="chart-locked-note">
                <Lock size={22} aria-hidden="true" className="mt-0.5 shrink-0" />
                <span>{t.rich("chartLockedNote", { b: (c) => <strong className="font-semibold">{c}</strong> })}</span>
              </p>
            )}

            <section className="card" aria-labelledby="chart-heading">
              <h2 id="chart-heading" className="font-heading text-lg font-semibold text-[var(--color-text)]">
                {t(`chartTitle.${metric}`)}
              </h2>
              <p className="text-base text-[var(--color-text-muted)]">
                {series!.unit}
                {first && last && ` · ${axisDay(first)}${first.id !== last.id ? ` – ${axisDay(last)}` : ""}`}
              </p>
              {points.length === 0 ? (
                <p className="mt-3 text-base text-[var(--color-text-muted)]" data-testid="chart-no-points">
                  {t("chartNoPoints", { range: rangeLabel })}
                </p>
              ) : (
                <div className="mt-3">
                  <HealthChart
                    metric={metric}
                    points={points}
                    ariaLabel={t("chartAria", { metric: t(`chartTitle.${metric}`), range: rangeLabel })}
                    xLabels={[axisDay(first), axisDay(last)]}
                    details={points.map((p) => `${valueText(p)} · ${metaText(p)}`)}
                    locale={locale}
                    testId="health-chart"
                  />
                  <Legend metric={metric} points={points} t={t} />
                  {points.length === 1 && (
                    <p className="mt-3 flex items-start gap-2 text-base text-[var(--color-text-muted)]" data-testid="chart-one-point">
                      <Info size={20} aria-hidden="true" className="mt-0.5 shrink-0" />
                      {t("chartOnePoint")}
                    </p>
                  )}
                </div>
              )}
            </section>

            {rows.length > 0 && (
              <section aria-labelledby="chart-list-heading" className="space-y-2">
                <h2 id="chart-list-heading" className="text-base font-semibold text-[var(--color-text-muted)]">
                  {t("chartAllEntries")}
                </h2>
                <ChartList rows={rows} workspaceId={ctx.workspaceId} recipientId={id} />
              </section>
            )}

            {isOwner && growth && points.some((p) => p.source === "entry") && (
              <p className="text-base text-[var(--color-text-muted)]">{t("chartEntriesHint")}</p>
            )}
            {locked.size > 0 && growth && <p className="text-base text-[var(--color-text-muted)]">{t("chartMeasurementsKept")}</p>}
          </>
        )}

        {ctx !== "failed" && ctx.role === "viewer" && (
          <p className="flex items-start gap-2 text-base text-[var(--color-text-muted)]">
            <Lock size={20} aria-hidden="true" className="mt-0.5 shrink-0" />
            {t("chartsViewerNote")}
          </p>
        )}
        {ctx !== "failed" && isOwner && index !== null && (
          <AddMeasurement
            workspaceId={ctx.workspaceId}
            recipientId={id}
            recipientName={ctx.recipientName}
            today={dayInTimezone(new Date(), ctx.timezone)}
            birthDate={ctx.recipient.date_of_birth || undefined}
            consentRequired={consentRequired}
          />
        )}
      </main>
    </div>
  );
}

type MeasurementFallback = { value: number; day: string } | null | undefined;

/** Line styles in words; for weight and height, which dots are weighings. */
function Legend({ metric, points, t }: { metric: ChartMetric; points: ChartPoint[]; t: (key: string) => string }) {
  const items: { label: string; mark: string; color: string }[] = [];
  if (metric === "blood_pressure") {
    items.push({ label: t("chartSystolic"), mark: "━", color: "var(--color-cat-health-ink)" });
    items.push({ label: t("chartDiastolic"), mark: "╍", color: "var(--color-cat-diaper-ink)" });
  } else if (isGrowthMetric(metric) && points.some((p) => p.source === "measurement")) {
    items.push({ label: t("chartMeasured"), mark: "○", color: "var(--color-cat-health-ink)" });
    if (points.some((p) => p.source === "entry")) items.push({ label: t("chartDaily"), mark: "●", color: "var(--color-cat-health-ink)" });
  }
  if (items.length === 0) return null;
  return (
    <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-base text-[var(--color-text)]" data-testid="chart-legend">
      {items.map((i) => (
        <li key={i.label}>
          <span aria-hidden="true" style={{ color: i.color }}>
            {i.mark}
          </span>{" "}
          {i.label}
        </li>
      ))}
    </ul>
  );
}
