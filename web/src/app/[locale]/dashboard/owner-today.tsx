import Link from "next/link";
import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { ChevronRight, CircleAlert, CircleCheck, CloudOff, Info, NotebookPen, OctagonAlert, TriangleAlert } from "lucide-react";
import type { Incident, Recipient, ReportEntry } from "@/lib/api-client";
import { CATEGORY_ORDER, categoryStyle } from "@/components/ui/CategoryIcon";
import { TodayTasks, type TodayTask } from "@/components/ui/TodayTasks";
import { formatClock } from "@/lib/format-time";
import { ageFrom } from "@/lib/recipient-details";
import { firstName, joinNames } from "@/lib/today";
import { formatVitalMeasurement } from "@/lib/vitals";
import type { LogCategory, Module } from "@/lib/constants.generated";
import { RecipientAvatar } from "@/components/ui/RecipientAvatar";
import { RecipientPicker, type PickerRow } from "./recipient-picker";

// The spec's 2×2 summary grid: the first four active modules.
const SUMMARY_TILES = 4;
// Up to three pills scroll in one row; with more, only the selected one
// stays and the rest move behind "Lainnya (n)" (a 360px row can't fit two
// long names plus "Lainnya").
const MAX_PILLS = 3;

/** Severity → banner style and icon (DESIGN.md §2.3). Literal classes for Tailwind. */
const SEVERITY_BANNER = {
  low: { box: "border-[var(--color-sev-low)] bg-[var(--color-sev-low-soft)] text-[var(--color-sev-low-ink)]", Icon: Info },
  medium: { box: "border-[var(--color-sev-medium)] bg-[var(--color-sev-medium-soft)] text-[var(--color-sev-medium-ink)]", Icon: TriangleAlert },
  high: { box: "border-[var(--color-sev-high)] bg-[var(--color-sev-high-soft)] text-[var(--color-sev-high-ink)]", Icon: CircleAlert },
  emergency: { box: "sev-emergency-ring border-[var(--color-sev-emergency)] bg-[var(--color-sev-emergency)] text-[var(--color-text-inverse)]", Icon: OctagonAlert },
} as const;

export interface OwnerTodayProps {
  locale: string;
  workspaceId: string;
  timezone: string;
  /** YYYY-MM-DD in the workspace timezone. */
  today: string;
  todayLabel: string;
  ownerName: string;
  bell: ReactNode;
  recipients: Recipient[];
  selected: Recipient;
  /** Today's entries for the selected recipient; undefined when they failed to load. */
  entries: ReportEntry[] | undefined;
  /** Unacknowledged incidents for the selected recipient, most severe first. */
  openIncidents: Incident[];
  /** First names of the caregivers assigned to the selected recipient. */
  carers: string[];
  /** Picker status per recipient id (only needed when pills overflow). */
  pickerStats: Record<string, { entries: number; openIncidents: number; topSeverity?: Incident["severity"] }>;
  /** Open workspace tasks, overdue first (see todayTasks in page.tsx). */
  tasks: TodayTask[];
}

/**
 * Owner "Hari Ini" (docs/design/hari-ini-pengelola.md): greeting, recipient
 * pills (with "Lainnya" + picker sheet when they overflow), the open-incident
 * banner, the recipient card, today's 2×2 summary tiles, the day-summary
 * status, the link to today's timeline, then the workspace task list (kept
 * on the owner's request, 2026-11-28).
 */
export async function OwnerToday(props: OwnerTodayProps) {
  const { locale, workspaceId, timezone, today, todayLabel, ownerName, bell, recipients, selected, entries, openIncidents, carers, pickerStats, tasks } = props;
  const t = await getTranslations({ locale, namespace: "today" });
  const tCategories = await getTranslations({ locale, namespace: "reports.categories" });
  const tLogging = await getTranslations({ locale, namespace: "logging" });
  const tIncidents = await getTranslations({ locale, namespace: "incidents" });

  const name = selected.display_name?.trim() || selected.full_name;
  const recipientHref = `/${locale}/recipients/${selected.id}`;
  const clock = (iso: string) => formatClock(iso, locale, timezone);
  const carerNames = carers.length > 0 ? joinNames(carers, t("namesAnd")) : t("caregiverFallback");

  // ── Pills: up to three fit; more → two pills (the selected one kept) + "Lainnya".
  const nameOf = (r: Recipient) => r.display_name?.trim() || r.full_name;
  const pills = recipients.length > MAX_PILLS ? [selected] : recipients;
  const pickerRows: PickerRow[] = recipients.map((r) => {
    const s = pickerStats[r.id] ?? { entries: 0, openIncidents: 0 };
    return {
      id: r.id,
      name: nameOf(r),
      photoUrl: r.photo_url,
      href: `/${locale}/dashboard?r=${r.id}`,
      status:
        s.openIncidents > 0
          ? t("pickerIncidents", { count: s.openIncidents })
          : s.entries > 0
            ? t("pickerEntries", { count: s.entries })
            : t("pickerNone"),
      severity: s.topSeverity,
    };
  });

  // ── Age · carers line on the recipient card.
  const age = ageFrom(selected.date_of_birth, today);
  const ageLabel = !age
    ? ""
    : age.unit === "years"
      ? t("ageYears", { count: age.count })
      : age.count > 0
        ? t("ageMonths", { count: age.count })
        : t("ageNewborn");
  const cardLine = [ageLabel, carers.length > 0 ? t("caredBy", { names: joinNames(carers, t("namesAnd")) }) : ""]
    .filter(Boolean)
    .join(" · ");

  // ── Tiles: the first four active modules, values from today's entries.
  const modules = (selected.enabled_modules ?? []) as Module[];
  const tileCategories = (modules.length === 0 ? CATEGORY_ORDER : CATEGORY_ORDER.filter((c) => modules.includes(c))).slice(0, SUMMARY_TILES);
  const tiles = tileCategories.map((cat) => {
    const list = (entries ?? []).filter((e) => e.category === cat).sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
    const latest = list.at(-1);
    let value = t("tileNoneOwner");
    if (latest) {
      const mood = cat === "mood" ? [...list].reverse().find((e) => e.subcategory) : undefined;
      const vital = cat === "health" ? [...list].reverse().find((e) => e.subcategory && e.value_json) : undefined;
      if (mood?.subcategory) {
        value = tLogging(`subcategories.mood.${mood.subcategory}`);
      } else if (vital?.subcategory && vital.value_json) {
        value = formatVitalMeasurement(vital.subcategory, vital.value_json);
      } else {
        // A day-summary entry carries its count; a regular entry is one.
        const count = list.reduce((n, e) => n + (e.is_summary && e.value_number ? e.value_number : 1), 0);
        value = t("tileCount", { count, category: cat as LogCategory });
      }
    }
    return { cat, label: tCategories(cat), value, detail: latest ? t("tileLastAt", { time: clock(latest.occurred_at) }) : "", empty: !latest };
  });

  // ── Day summary status (is_summary entries, latest wins).
  const summaryEntry = (entries ?? []).filter((e) => e.is_summary).sort((a, b) => a.occurred_at.localeCompare(b.occurred_at)).at(-1);
  const entryCount = entries?.length ?? 0;

  const topIncident = openIncidents[0];

  return (
    <>
      <section className="mx-auto max-w-5xl px-5 pt-2 md:px-6 md:pt-8">
        <div className="flex items-start gap-3">
          <span
            aria-hidden="true"
            className="mt-1 flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--color-lavender-soft)] font-heading text-lg font-bold text-[var(--color-lavender-ink)]"
          >
            {ownerName.trim().charAt(0).toUpperCase()}
          </span>
          <div className="min-w-0 flex-1">
            <h1 className="text-[22px] leading-[1.3] font-bold wrap-anywhere text-[var(--color-text)]">
              {t("greetingOwner", { name: firstName(ownerName) })}
            </h1>
            <p className="mt-1 text-base wrap-anywhere text-[var(--color-text-muted)]">{t("ownerSubline", { name })}</p>
          </div>
          {bell}
        </div>
      </section>

      <main className="mx-auto max-w-5xl px-5 py-6 md:px-6">
        {recipients.length > 1 && (
          <nav aria-label={t("switcherLabel")} className="mb-6">
            <ul className="-mx-5 flex gap-2 overflow-x-auto px-5 py-1.5 md:mx-0 md:px-0">
              {pills.map((r) => {
                const on = r.id === selected.id;
                return (
                  <li key={r.id} className="shrink-0">
                    <Link
                      href={`/${locale}/dashboard?r=${r.id}`}
                      aria-current={on ? "true" : undefined}
                      aria-label={nameOf(r)}
                      className={`inline-flex min-h-11 max-w-40 items-center rounded-full px-4 text-base font-medium ${
                        on
                          ? "bg-[var(--color-accent)] text-[var(--color-text-inverse)]"
                          : "bg-[var(--color-surface)] text-[var(--color-text)] shadow-[var(--shadow-xs)]"
                      }`}
                    >
                      <span className="truncate">{nameOf(r)}</span>
                    </Link>
                  </li>
                );
              })}
              {recipients.length > MAX_PILLS && (
                <li className="shrink-0">
                  <RecipientPicker
                    label={t("more", { count: recipients.length - pills.length })}
                    title={t("pickerTitle")}
                    subtitle={t("pickerSubtitle", { count: recipients.length })}
                    rows={pickerRows}
                    selectedId={selected.id}
                  />
                </li>
              )}
            </ul>
          </nav>
        )}

        <div className="space-y-6 md:grid md:grid-cols-2 md:gap-6 md:space-y-0">
          {topIncident && (
            <Link
              href={`${recipientHref}?date=${topIncident.occurred_at.slice(0, 10)}`}
              data-testid="owner-open-incident"
              className={`flex items-start gap-3 rounded-lg border-2 p-4 md:col-start-1 ${SEVERITY_BANNER[topIncident.severity].box}`}
            >
              {(() => {
                const { Icon } = SEVERITY_BANNER[topIncident.severity];
                return <Icon size={24} aria-hidden="true" className="mt-0.5 shrink-0" />;
              })()}
              <span className="min-w-0 flex-1">
                <span className="block text-base font-semibold">
                  {t("incidentOpen", { level: tIncidents(`severities.${topIncident.severity}`) })}
                  {openIncidents.length > 1 && <span className="font-normal"> · {t("incidentMore", { count: openIncidents.length - 1 })}</span>}
                </span>
                <span className="block text-base">
                  {[tIncidents(`types.${topIncident.type}`), clock(topIncident.occurred_at), firstName(topIncident.reporter_name)].filter(Boolean).join(" · ")}
                </span>
                <span className="mt-1 block text-base font-medium underline">{t("incidentLink")}</span>
              </span>
            </Link>
          )}

          <Link
            href={recipientHref}
            aria-label={t("openTimeline", { name })}
            data-testid="owner-recipient-card"
            className="flex items-center gap-4 rounded-xl bg-[var(--color-highlight-soft)] p-4 md:col-start-1"
          >
            <RecipientAvatar
              name={name}
              photoUrl={selected.photo_url}
              className="h-18 w-18 rounded-full"
              initialClassName="bg-linear-to-br from-[var(--color-surface)] to-[var(--color-highlight)] font-heading text-2xl font-bold text-[var(--color-highlight-ink)]"
            />
            <span className="min-w-0 flex-1">
              <span className="block font-heading text-[22px] leading-[1.3] font-bold wrap-anywhere text-[var(--color-text)]">{name}</span>
              {cardLine && <span className="block text-base wrap-anywhere text-[var(--color-text-muted)]">{cardLine}</span>}
            </span>
            <ChevronRight size={22} aria-hidden="true" className="shrink-0 text-[var(--color-text-muted)]" />
          </Link>

          <section aria-labelledby="owner-today-heading" className="md:col-start-2 md:row-span-4 md:row-start-1">
            <h2 id="owner-today-heading" className="mb-3 text-xl font-semibold text-[var(--color-text)]">
              {t("todayTitle", { date: todayLabel })}
            </h2>
            {entries === undefined ? (
              <div role="alert" className="card flex flex-col items-center gap-3 py-6 text-center">
                <span aria-hidden="true" className="flex h-14 w-14 items-center justify-center rounded-full bg-[var(--color-error-soft)] text-[var(--color-error-ink)]">
                  <CloudOff size={28} />
                </span>
                <p className="text-base font-semibold text-[var(--color-text)]">{t("tilesErrorTitle")}</p>
                <Link href={`/${locale}/dashboard?r=${selected.id}`} className="btn-base btn-primary touch-target">
                  {t("retry")}
                </Link>
              </div>
            ) : (
              <ul className={`grid gap-3 ${tiles.length === 1 ? "grid-cols-1" : "grid-cols-2"}`}>
                {tiles.map(({ cat, label, value, detail, empty }) => {
                  const { icon: Icon, soft, ink } = categoryStyle(cat);
                  return (
                    <li key={cat}>
                      <Link
                        href={`${recipientHref}?date=${today}&category=${cat}`}
                        data-testid={`owner-tile-${cat}`}
                        aria-label={t("tileAriaOwner", { category: label, value })}
                        className={`flex h-full min-h-36 flex-col items-center justify-center gap-1 rounded-xl px-2 py-4 text-center ${soft}`}
                      >
                        <Icon size={28} aria-hidden="true" className={ink} />
                        <span className="text-base font-medium text-[var(--color-text)]">{label}</span>
                        <span
                          className={
                            empty
                              ? "text-base text-[var(--color-text-muted)]"
                              : "font-heading text-[26px] leading-8 font-bold tabular-nums wrap-anywhere text-[var(--color-text)]"
                          }
                        >
                          {value}
                        </span>
                        {detail && <span className="text-base tabular-nums text-[var(--color-text-muted)]">{detail}</span>}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {entries !== undefined &&
            (summaryEntry ? (
              <Link
                href={recipientHref}
                data-testid="owner-day-summary"
                className="flex items-start gap-3 rounded-lg bg-[var(--color-success-soft)] p-4 text-[var(--color-success-ink)] md:col-start-1"
              >
                <CircleCheck size={24} aria-hidden="true" className="mt-0.5 shrink-0" />
                <span className="min-w-0 flex-1">
                  <span className="block text-base font-semibold">{t("ownerSummaryDoneTitle")}</span>
                  <span className="block text-base">
                    {t("ownerSummaryDoneBody", { name: firstName(summaryEntry.contributor_name) || carerNames, time: clock(summaryEntry.occurred_at) })}
                  </span>
                </span>
              </Link>
            ) : (
              <div data-testid="owner-day-summary" className="card flex items-start gap-3 md:col-start-1">
                <NotebookPen size={24} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--color-text-muted)]" />
                <div className="min-w-0 flex-1">
                  <p className="text-base font-semibold text-[var(--color-text)]">
                    {entryCount === 0 ? t("ownerSummaryEmptyTitle") : t("ownerSummaryPendingTitle")}
                  </p>
                  <p className="text-base text-[var(--color-text-muted)]">
                    {entryCount === 0 ? t("ownerSummaryEmptyBody", { names: carerNames }) : t("ownerSummaryPendingBody", { names: carerNames })}
                  </p>
                </div>
              </div>
            ))}

          <Link
            href={recipientHref}
            data-testid="owner-see-all"
            className="btn-base btn-ghost touch-target w-full justify-between md:col-start-1"
          >
            <span>{t("seeAllToday", { count: entryCount })}</span>
            <ChevronRight size={22} aria-hidden="true" />
          </Link>
        </div>

        {tasks.length > 0 && (
          <div className="mt-8">
            <TodayTasks workspaceId={workspaceId} tasks={tasks} allHref={`${recipientHref}?tab=tasks`} owner />
          </div>
        )}
      </main>
    </>
  );
}
