"use client";

// Client pieces of the "Hari Ini" home screen. Client only because the sheets
// hold open/close state; all data arrives as props from the server page.

import Link from "next/link";
import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { OctagonAlert, ChevronRight, TriangleAlert, NotebookPen, CircleCheck } from "lucide-react";
import type { LogCategory, Module } from "@/lib/constants.generated";
import { CATEGORY_ORDER, categoryStyle } from "@/components/ui/CategoryIcon";
import { LogFlow } from "@/components/ui/LogFlow";
import { SummarySheet } from "@/components/ui/SummarySheet";

/** Today's latest entry in a category: its time, and the logger's first
 *  name when it wasn't the signed-in user. */
export interface LastLogged {
  time: string;
  by?: string;
}

interface QuickLogProps {
  recipientId: string;
  workspaceId: string;
  modules: readonly Module[];
  lastLogged: Partial<Record<LogCategory, LastLogged>>;
  /** Time today's day-end summary was filed ("17.05"); undefined if not yet. */
  summaryFiledAt?: string;
}

/**
 * "Catat cepat" (docs/design/hari-ini-pengasuh.md §0): one pastel tile per
 * enabled category. A tile opens the logging sheet straight on that
 * category's options, so a log is tile → option → saved (DESIGN.md rule 1:
 * ≤ 3 taps). Each tile shows when it was last logged today and, if someone
 * else logged it, who. Below: "Catat insiden" and the end-of-day summary card.
 */
export function QuickLog({ recipientId, workspaceId, modules, lastLogged, summaryFiledAt }: QuickLogProps) {
  const t = useTranslations("today");
  const tCategories = useTranslations("reports.categories");
  const tIncidents = useTranslations("incidents");

  // A recipient saved before modules existed has none; offer everything.
  const categories =
    modules.length === 0 ? CATEGORY_ORDER : CATEGORY_ORDER.filter((c) => modules.includes(c));

  return (
    <LogFlow recipientId={recipientId} workspaceId={workspaceId} modules={modules}>
      {({ openLogging, openIncident }) => (
        <section aria-labelledby="quick-log-heading" className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <h2 id="quick-log-heading" className="text-xl font-semibold text-[var(--color-text)]">
              {t("quickLog")}
            </h2>
            <button
              type="button"
              onClick={() => openLogging()}
              data-testid="quick-log-all"
              className="touch-target inline-flex items-center px-2 text-base font-medium text-[var(--color-accent)]"
            >
              {t("allCategories")}
            </button>
          </div>

          <ul className="grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-5">
            {categories.map((cat) => {
              const last = lastLogged[cat];
              const label = tCategories(cat);
              const { icon: Icon, soft, ink } = categoryStyle(cat);
              return (
                <li key={cat}>
                  <button
                    type="button"
                    onClick={() => openLogging(cat)}
                    data-testid={`quick-log-${cat}`}
                    aria-label={
                      !last
                        ? t("tileAriaNone", { category: label })
                        : last.by
                          ? t("tileAriaBy", { category: label, time: last.time, name: last.by })
                          : t("tileAria", { category: label, time: last.time })
                    }
                    className={`flex h-full min-h-30 w-full flex-col items-center justify-center gap-1 rounded-lg px-1 py-3 text-center transition-transform duration-[120ms] active:scale-[0.97] ${soft}`}
                  >
                    <Icon size={28} aria-hidden="true" className={`mb-1 ${ink}`} />
                    <span className="text-base font-medium leading-tight text-[var(--color-text)]">
                      {label}
                    </span>
                    <span aria-hidden="true" className="text-base tabular-nums text-[var(--color-text-muted)]">
                      {last?.time ?? t("tileNone")}
                    </span>
                    {last?.by && (
                      <span aria-hidden="true" className="text-base leading-tight wrap-anywhere text-[var(--color-text-muted)]">
                        {last.by}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>

          <button
            type="button"
            onClick={openIncident}
            data-testid="home-open-incident"
            className="btn-base touch-target w-full bg-[var(--color-surface)] text-base text-[var(--color-error-ink)] ring-2 ring-[var(--color-error)] ring-inset hover:bg-[var(--color-error-soft)]"
          >
            <OctagonAlert size={22} aria-hidden="true" />
            <span>{tIncidents("report")}</span>
          </button>

          <DaySummaryCard
            recipientId={recipientId}
            workspaceId={workspaceId}
            modules={modules}
            filedAt={summaryFiledAt}
          />
        </section>
      )}
    </LogFlow>
  );
}

/**
 * "Ringkasan akhir hari": a terracotta-soft card that opens the CGR-007
 * day-end count summary. It says whether today's summary is in ("Sudah diisi
 * · 17.05", from entries flagged is_summary) or still due ("Belum diisi").
 * Filing another one stays possible: a later summary adds to the counts.
 */
function DaySummaryCard({
  recipientId,
  workspaceId,
  modules,
  filedAt,
}: {
  recipientId: string;
  workspaceId: string;
  modules: readonly Module[];
  filedAt?: string;
}) {
  const t = useTranslations("today");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const handleLogged = useCallback(() => router.refresh(), [router]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        data-testid="home-day-summary"
        className="flex min-h-14 w-full items-center gap-3 rounded-lg bg-[var(--color-highlight-soft)] p-4 text-left transition-transform duration-[120ms] active:scale-[0.99]"
      >
        <span
          aria-hidden="true"
          className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--color-surface)] text-[var(--color-highlight-ink)]"
        >
          <NotebookPen size={24} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-base font-semibold text-[var(--color-text)]">
            {t("summaryCardTitle")}
          </span>
          {filedAt ? (
            <span className="flex items-center gap-1.5 text-base font-medium text-[var(--color-success-ink)]">
              <CircleCheck size={18} aria-hidden="true" className="shrink-0" />
              {t("summaryCardDone", { time: filedAt })}
            </span>
          ) : (
            <span className="block text-base text-[var(--color-text-muted)]">{t("summaryCardPending")}</span>
          )}
        </span>
        <ChevronRight size={22} aria-hidden="true" className="shrink-0 text-[var(--color-text-muted)]" />
      </button>
      <SummarySheet
        open={open}
        onClose={() => setOpen(false)}
        recipientId={recipientId}
        workspaceId={workspaceId}
        modules={[...modules]}
        onLogged={handleLogged}
      />
    </>
  );
}

export interface RecipientTodaySummary {
  id: string;
  name: string;
  lastMeal?: string;
  lastMedication?: string;
  entryCount: number;
  incidentCount: number;
  /** i18n key suffix of the most severe incident today, if any. */
  topSeverity?: "low" | "medium" | "high" | "emergency";
}

/** Owner home: one card per recipient with today at a glance. The whole
 *  card opens the recipient's timeline. */
export function RecipientTodayCard({ summary }: { summary: RecipientTodaySummary }) {
  const t = useTranslations("today");
  const tDashboard = useTranslations("dashboard");
  const tSeverity = useTranslations("incidents.severities");
  const locale = useLocale();
  const initial = summary.name.trim().charAt(0).toUpperCase();

  const stats = [
    { label: t("lastMeal"), value: summary.lastMeal ?? "—" },
    { label: t("lastMedication"), value: summary.lastMedication ?? "—" },
    { label: t("entriesToday"), value: String(summary.entryCount) },
    { label: t("incidentsToday"), value: String(summary.incidentCount) },
  ];

  return (
    <Link
      href={`/${locale}/recipients/${summary.id}`}
      aria-label={tDashboard("openRecipient", { name: summary.name })}
      className="card block transition-colors hover:bg-[var(--color-surface-hover)]"
    >
      <div className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent-soft)] text-lg font-semibold text-[var(--color-accent-ink)]"
        >
          {initial}
        </span>
        <h3 className="min-w-0 flex-1 text-lg font-semibold wrap-anywhere text-[var(--color-text)]">
          {summary.name}
        </h3>
        <ChevronRight size={22} className="shrink-0 text-[var(--color-text-muted)]" aria-hidden="true" />
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-2">
        {stats.map((s) => (
          <div key={s.label} className="rounded-md bg-[var(--color-bg)] px-3 py-2">
            <dt className="text-sm text-[var(--color-text-muted)]">{s.label}</dt>
            <dd className="text-lg font-semibold tabular-nums text-[var(--color-text)]">{s.value}</dd>
          </div>
        ))}
      </dl>
      {summary.topSeverity && (
        // Status = colour + icon + text (DESIGN.md rule 8).
        <p
          className={`mt-3 flex items-center gap-2 rounded-md px-3 py-2 text-base font-medium ${
            summary.topSeverity === "low"
              ? "bg-[var(--color-sev-low-soft)] text-[var(--color-sev-low-ink)]"
              : summary.topSeverity === "medium"
                ? "bg-[var(--color-sev-medium-soft)] text-[var(--color-sev-medium-ink)]"
                : "bg-[var(--color-sev-high-soft)] text-[var(--color-sev-high-ink)]"
          }`}
        >
          <TriangleAlert size={20} aria-hidden="true" className="shrink-0" />
          <span>
            {t("incidentAlert", {
              count: summary.incidentCount,
              severity: tSeverity(summary.topSeverity),
            })}
          </span>
        </p>
      )}
    </Link>
  );
}
