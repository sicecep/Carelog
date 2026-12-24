import type { ReactNode } from "react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { CircleAlert } from "lucide-react";
import { AppHeader } from "@/components/ui/AppHeader";
import { ChartLegend, HealthChart } from "@/components/ui/HealthChart";
import { PrintButton } from "@/components/ui/PrintButton";
import { APIError } from "@/lib/api-client";
import { chartUnit, formatPointWhen, type ChartPoint } from "@/lib/charts";
import { formatPartialDate } from "@/lib/health";
import { MAX_SUMMARY_DAYS, parseSummaryQuery, summaryApi, summaryErrorsFromServer, type Summary, type SummaryCard, type SummaryError } from "@/lib/summary";
import { formatVisitDay } from "@/lib/visits";
import { HealthLoadError } from "../../../health-section";
import { loadHealthPage } from "../../load";
import { SummaryLocked, summaryLimits } from "../shared";

interface SummaryPrintPageProps {
  params: Promise<{ locale: string; id: string }>;
  searchParams: Promise<{ from?: string; to?: string; sections?: string; insurance?: string }>;
}

type T = Awaited<ReturnType<typeof getTranslations<"health">>>;

/**
 * The doctor summary as an A4 page (docs/design/health-records.md §6,
 * mockup 29). Built on every request, never stored. The paper stays light
 * whatever the theme; the toolbar and nav are hidden in print.
 */
export default async function SummaryPrintPage({ params, searchParams }: SummaryPrintPageProps) {
  const { locale, id } = await params;
  const req = parseSummaryQuery(await searchParams);
  const t = await getTranslations({ locale, namespace: "health" });
  const ctx = await loadHealthPage(locale, id, { ownerOnly: true });
  const formHref = `/${locale}/recipients/${id}/health/summary`;

  let summary: Summary | null = null;
  let locked = false;
  let invalid: SummaryError | null = null;
  if (ctx !== "failed") {
    try {
      summary = (await summaryApi.get(ctx.workspaceId, id, req, ctx.forwarded)).data;
    } catch (err) {
      if (err instanceof APIError && err.code === "upgrade_required") locked = true;
      else if (err instanceof APIError && err.code === "validation_error") {
        const e = summaryErrorsFromServer(err.message);
        invalid = e.from ?? e.to ?? e.sections ?? "date";
      } else console.error("health summary: load failed", err instanceof APIError ? err.code : err);
    }
  }
  const historyDays = ctx !== "failed" ? (summaryLimits(ctx.plan)?.historyDays ?? null) : null;

  return (
    <div className="min-h-screen bg-[var(--color-bg)] pb-20 md:pb-0 print:min-h-0 print:bg-transparent print:p-0">
      <div className="print:hidden">
        <AppHeader locale={locale} backHref={formHref} backLabel={t("summaryTitle")} title={t("summaryTitle")} />
      </div>
      <main className="mx-auto max-w-3xl space-y-4 px-4 py-6 pb-28 sm:px-6 print:max-w-none print:p-0" data-testid="summary-print-page">
        {locked ? (
          <SummaryLocked t={t} />
        ) : invalid ? (
          <div className="card space-y-3" data-testid="summary-invalid">
            <p role="alert" className="flex items-start gap-2 text-base text-[var(--color-error-ink)]">
              <CircleAlert size={20} aria-hidden="true" className="mt-0.5 shrink-0" />
              {t(`summaryError.${invalid}`, { days: historyDays ?? MAX_SUMMARY_DAYS })}
            </p>
            <Link href={formHref} className="btn-base btn-secondary touch-target text-base">
              {t("summaryBackToForm")}
            </Link>
          </div>
        ) : ctx === "failed" || !summary ? (
          <HealthLoadError label={t("summaryLoadError")} retry={t("retry")} />
        ) : (
          <>
            <div className="flex justify-end print:hidden">
              <PrintButton label={t("summaryPrint")} testId="summary-print" />
            </div>
            <SummaryPaper summary={summary} locale={locale} timezone={ctx.timezone} t={t} />
          </>
        )}
      </main>
    </div>
  );
}

function SummaryPaper({ summary: s, locale, timezone, t }: { summary: Summary; locale: string; timezone: string; t: T }) {
  const sameYear = s.from.slice(0, 4) === s.to.slice(0, 4);
  const fromText = sameYear ? formatVisitDay(s.from, locale).replace(/ \d{4}$/, "") : formatVisitDay(s.from, locale);
  const headerLine = [
    s.recipient.age_years !== null ? t("summaryAge", { n: s.recipient.age_years }) : null,
    `${fromText} – ${formatVisitDay(s.to, locale)}`,
    t("summaryCreated", { date: formatVisitDay(s.created_on, locale) }),
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <article className="paper rounded-[var(--radius-lg)] px-6 py-8 shadow-sm sm:px-12 print:rounded-none print:p-0 print:shadow-none" data-testid="summary-paper">
      <header className="mb-6">
        <h1 className="font-heading text-2xl font-bold text-[var(--color-text)]">{t("summaryHeading", { name: s.recipient.name })}</h1>
        <p className="text-base text-[var(--color-text-muted)]">{headerLine}</p>
        <p className="mt-2 inline-block rounded-[var(--radius-sm)] border border-[var(--color-border-strong)] px-2.5 py-1 text-base text-[var(--color-text)]" data-testid="summary-disclaimer">
          {t("summaryDisclaimer")}
        </p>
      </header>

      <div className="space-y-6">
        {s.sections.map((name) => {
          switch (name) {
            case "card":
              return s.card ? (
                <Section key={name} name={name} title={t("summarySection.card")}>
                  <CardLines card={s.card} t={t} />
                </Section>
              ) : null;
            case "medication":
              return (
                <Section key={name} name={name} title={t("summaryMedName")}>
                  {!s.medication?.length ? <Empty>{t("summaryEmpty.medication")}</Empty> : <MedicationTable rows={s.medication} t={t} />}
                </Section>
              );
            case "visits":
              return (
                <Section key={name} name={name} title={t("summarySection.visits")}>
                  {!s.visits?.length ? (
                    <Empty>{t("summaryEmpty.visits")}</Empty>
                  ) : (
                    <ul className="space-y-3">
                      {s.visits.map((v) => (
                        <li key={v.id} className="text-base text-[var(--color-text)]">
                          <p className="font-semibold">{[formatVisitDay(v.visited_on, locale), v.doctor].filter(Boolean).join(" · ")}</p>
                          {v.reason && <p>{v.reason}</p>}
                          {v.result && <Line label={t("visitResult")} text={v.result} />}
                          {v.advice && <Line label={t("visitAdvice")} text={v.advice} />}
                        </li>
                      ))}
                    </ul>
                  )}
                </Section>
              );
            case "vaccines":
              return (
                <Section key={name} name={name} title={t("summarySection.vaccines")}>
                  {!s.vaccines?.length ? (
                    <Empty>{t("summaryEmpty.vaccines")}</Empty>
                  ) : (
                    <p className="text-base text-[var(--color-text)]">
                      {s.vaccines
                        .map((v) => `${v.vaccine_name}${v.dose_label ? ` (${v.dose_label})` : ""}, ${formatPartialDate(v.given_on, locale)}`)
                        .join(" · ")}
                    </p>
                  )}
                </Section>
              );
            case "charts":
              return !s.charts?.length ? (
                <Section key={name} name={name} title={t("summarySection.charts")}>
                  <Empty>{t("summaryEmpty.charts")}</Empty>
                </Section>
              ) : (
                <div key={name} className="space-y-6" data-testid="summary-section-charts">
                  {s.charts.map((c) => (
                    <section key={c.metric} className="break-inside-avoid" data-testid={`summary-chart-${c.metric}`}>
                      <h2 className="mb-3 border-b border-[var(--color-border-strong)] pb-1 font-heading text-lg font-semibold text-[var(--color-text)]">
                        {t(`chartTitle.${c.metric}`)} ({chartUnit(c.metric)})
                      </h2>
                      {/* 75mm in print keeps the SVG labels near 16px and two charts on a page. */}
                      <div className="max-w-md print:max-w-[75mm]">
                        <HealthChart
                          metric={c.metric}
                          points={c.points}
                          ariaLabel={t(`chartTitle.${c.metric}`)}
                          xLabels={[day(c.points[0], locale, timezone, sameYear), day(c.points[c.points.length - 1], locale, timezone, sameYear)]}
                          details={[]}
                          locale={locale}
                          interactive={false}
                        />
                      </div>
                      <ChartLegend metric={c.metric} points={c.points} t={t} />
                    </section>
                  ))}
                </div>
              );
          }
        })}
      </div>
    </article>
  );
}

/** "18 Nov"; with the year only when the period spans two years. */
function day(p: ChartPoint, locale: string, timezone: string, dropYear: boolean): string {
  const text = formatPointWhen({ ...p, date_only: true }, locale, timezone);
  return dropYear ? text.replace(/ \d{4}$/, "") : text;
}

function Section({ name, title, children }: { name: string; title: string; children: ReactNode }) {
  return (
    <section className="break-inside-avoid" data-testid={`summary-section-${name}`}>
      <h2 className="mb-2 border-b border-[var(--color-border-strong)] pb-1 font-heading text-lg font-semibold text-[var(--color-text)]">{title}</h2>
      {children}
    </section>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="text-base italic text-[var(--color-text-muted)]">{children}</p>;
}

function Line({ label, text }: { label: string; text: string }) {
  return (
    <p className="text-base text-[var(--color-text)]">
      <strong className="font-semibold">{label}:</strong> {text}
    </p>
  );
}

function CardLines({ card, t }: { card: SummaryCard; t: T }) {
  const allergies =
    card.allergy_status === "listed"
      ? card.allergies.map((a) => (a.reaction ? `${a.name} (${a.reaction})` : a.name)).join(", ")
      : card.allergy_status === "none"
        ? t("allergyNone")
        : t("allergyUnknown");
  const blood = card.blood_type
    ? card.rhesus
      ? t("bloodWithRhesus", { type: card.blood_type, rhesus: t(`rhesus.${card.rhesus}`) })
      : card.blood_type
    : "";
  const ins = card.insurance;
  const other = ins && (ins.other_name || ins.other_number) ? [ins.other_name, ins.other_number].filter(Boolean).join(" ") : "";
  return (
    <div className="space-y-0.5">
      <Line label={t("summaryAllergies")} text={allergies} />
      {card.conditions.length > 0 && <Line label={t("summaryConditions")} text={card.conditions.join(", ")} />}
      {blood && <Line label={t("summaryBlood")} text={blood} />}
      {ins?.bpjs_number && <Line label={t("summaryBpjs")} text={groupDigits(ins.bpjs_number)} />}
      {other && <Line label={t("summaryOtherInsurance")} text={other} />}
    </div>
  );
}

/** "0001 2345 6789 0": BPJS numbers read in groups of four. */
function groupDigits(value: string): string {
  return value.replace(/\s+/g, "").replace(/(.{4})(?=.)/g, "$1 ");
}

function MedicationTable({ rows, t }: { rows: NonNullable<Summary["medication"]>; t: T }) {
  const th = "py-2 pr-3 text-left text-base font-semibold text-[var(--color-text)]";
  const td = "py-2 pr-3 text-base text-[var(--color-text)]";
  return (
    <table className="w-full border-collapse">
      <thead>
        <tr className="border-b border-[var(--color-border)]">
          <th className={th}>{t("summaryMedName")}</th>
          <th className={th}>{t("summaryMedTimes")}</th>
          <th className={th}>{t("summaryMedGiven")}</th>
          <th className={th}>{t("summaryMedRefused")}</th>
          <th className={th}>{t("summaryMedUnrecorded")}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((m, i) => (
          <tr key={`${m.name}-${m.dose_text}-${i}`} className="border-b border-[var(--color-border)]">
            <td className={td}>{m.dose_text ? `${m.name}, ${m.dose_text}` : m.name}</td>
            <td className={td}>{m.times.length ? m.times.join(", ") : t("summaryMedAsNeeded")}</td>
            <td className={td}>{m.given}</td>
            <td className={td}>{m.refused_or_skipped}</td>
            <td className={td}>{m.unrecorded}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
