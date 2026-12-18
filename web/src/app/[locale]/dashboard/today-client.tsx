"use client";

// Client pieces of the "Hari Ini" home screen. Client only because the sheets
// hold open/close state; all data arrives as props from the server page.

import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { OctagonAlert, ChevronRight, NotebookPen, CircleCheck, Pill } from "lucide-react";
import type { LogCategory, Module } from "@/lib/constants.generated";
import { CATEGORY_ORDER, categoryStyle } from "@/components/ui/CategoryIcon";
import { LogFlow } from "@/components/ui/LogFlow";
import type { AlreadyLogged } from "@/lib/already-logged";
import { SummarySheet } from "@/components/ui/SummarySheet";
import { DoseList } from "@/components/ui/DoseList";
import { formatDoseTime, nextDose, type DoseView } from "@/lib/medication";

/** Today's latest entry in a category: its time, and the logger's first
 *  name when it wasn't the signed-in user. */
export interface LastLogged {
  time: string;
  by?: string;
}

interface QuickLogProps {
  recipientId: string;
  recipientName: string;
  workspaceId: string;
  modules: readonly Module[];
  lastLogged: Partial<Record<LogCategory, LastLogged>>;
  /** First name of the owner an incident goes to; undefined when the viewer is the owner. */
  ownerName?: string;
  /** Today's latest entry by someone else, for the sheet's "Sudah dicatat" banner. */
  alreadyLogged: Partial<Record<LogCategory, AlreadyLogged>>;
  /** Workspace IANA zone, for the day-end summary's "today". */
  timezone: string;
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
export function QuickLog({
  recipientId,
  recipientName,
  workspaceId,
  modules,
  lastLogged,
  alreadyLogged,
  ownerName,
  timezone,
  summaryFiledAt,
}: QuickLogProps) {
  const t = useTranslations("today");
  const tCategories = useTranslations("reports.categories");
  const tIncidents = useTranslations("incidents");

  // A recipient saved before modules existed has none; offer everything.
  const categories =
    modules.length === 0 ? CATEGORY_ORDER : CATEGORY_ORDER.filter((c) => modules.includes(c));

  return (
    <LogFlow
      recipientId={recipientId}
      recipientName={recipientName}
      workspaceId={workspaceId}
      modules={modules}
      alreadyLogged={alreadyLogged}
      ownerName={ownerName}
    >
      {({ openLogging, openIncident, justLogged }) => (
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
                    data-flash={justLogged === cat ? "true" : undefined}
                    className={`flex h-full min-h-30 w-full flex-col items-center justify-center gap-1 rounded-lg px-1 py-3 text-center transition-[transform,box-shadow] duration-[120ms] active:scale-[0.97] ${soft} ${
                      justLogged === cat ? "ring-2 ring-[var(--color-accent)] ring-inset" : ""
                    }`}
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
            recipientName={recipientName}
            timezone={timezone}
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
  recipientName,
  timezone,
  workspaceId,
  modules,
  filedAt,
}: {
  recipientId: string;
  recipientName: string;
  timezone: string;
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
      {open && (
        <SummarySheet
          open
          onClose={() => setOpen(false)}
          recipientId={recipientId}
          recipientName={recipientName}
          workspaceId={workspaceId}
          modules={modules}
          timezone={timezone}
          onLogged={handleLogged}
        />
      )}
    </>
  );
}

interface TodayDosesProps {
  doses: DoseView[];
  recipientName: string;
  workspaceId: string;
  recipientId: string;
  viewerId: string;
  timezone: string;
}

/**
 * "Obat hari ini · {name}" (health mockup 3): the next dose to give, with
 * one button straight into the dose sheet, then the whole list for today.
 */
export function TodayDoses({ doses, recipientName, ...list }: TodayDosesProps) {
  const t = useTranslations("health");
  const locale = useLocale();
  const [selected, setSelected] = useState<DoseView | null>(null);
  const next = nextDose(doses, new Date());

  return (
    <section aria-labelledby="today-doses-heading" className="space-y-3" data-testid="today-doses">
      <h2 id="today-doses-heading" className="text-xl font-semibold wrap-anywhere text-[var(--color-text)]">
        {t("todayCardTitle", { name: recipientName })}
      </h2>
      {next && (
        <div className="card space-y-3" data-testid="today-next-dose">
          <div className="flex gap-3">
            <span
              aria-hidden="true"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-[var(--color-accent-soft)] text-[var(--color-accent-ink)]"
            >
              <Pill size={22} />
            </span>
            <div className="min-w-0 flex-1 wrap-anywhere">
              <p className="text-base text-[var(--color-text-muted)]">
                {t("nextDose", { time: formatDoseTime(next.due_at, locale, list.timezone) })}
              </p>
              <p className="text-lg font-semibold text-[var(--color-text)]">{[next.name, next.dose_text].join(", ")}</p>
              {next.meal_instruction && <p className="text-base text-[var(--color-text-muted)]">{t(`meal.${next.meal_instruction}`)}</p>}
            </div>
          </div>
          {next.recordable && (
            <button
              type="button"
              onClick={() => setSelected(next)}
              data-testid="today-record-dose"
              className="btn-base btn-primary touch-target w-full text-base"
            >
              {t("recordThis")}
            </button>
          )}
        </div>
      )}
      <DoseList doses={doses} {...list} canRecord selected={selected} onSelectedChange={setSelected} />
    </section>
  );
}
