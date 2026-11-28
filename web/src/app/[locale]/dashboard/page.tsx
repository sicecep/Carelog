import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { ChevronRight, CloudOff, Info, UserRound } from "lucide-react";
import {
  APIError,
  api,
  assignmentApi,
  authApi,
  incidentApi,
  memberApi,
  recipientApi,
  shiftApi,
  taskApi,
  notificationApi,
  workspaceApi,
  type AssignedCaregiver,
  type Incident,
  type Member,
  type MeResponse,
  type Recipient,
  type ReportEntry,
  type Task,
  type Notification,
  type ShiftRow as OpenShift,
} from "@/lib/api-client";
import { AppHeader } from "@/components/ui/AppHeader";
import { EmptyState } from "./recipients-section";
import {
  QuickLog,
  RecipientTodayCard,
  type LastLogged,
  type RecipientTodaySummary,
} from "./today-client";
import { HomeTasks } from "@/components/ui/HomeTasks";
import { NotificationBell } from "@/components/ui/NotificationBell";
import { ShiftRow } from "@/components/ui/ShiftRow";
import { StandingInstruction } from "@/components/ui/StandingInstruction";
import { TodayTasks, type TodayTask } from "@/components/ui/TodayTasks";
import { TimelineList } from "../recipients/[id]/detail-sections";
import { DEFAULT_TIMEZONE, formatClock } from "@/lib/format-time";
import { dayInTimezone } from "@/lib/day";
import { ageBetween, clockInTimezone, dayPeriod, firstName, joinNames } from "@/lib/today";
import { MODULES, type LogCategory, type Module } from "@/lib/constants.generated";

interface DashboardPageProps {
  params: Promise<{ locale: string }>;
  /** `r`: the recipient a caregiver is looking at (switcher). */
  searchParams: Promise<{ r?: string }>;
}

// How many of today's entries the home screen previews; the rest are one tap
// away on the recipient's timeline.
const RECENT_ENTRIES = 3;

interface ParentNote {
  note_type: "standing" | "daily";
  content: string;
}

const isModule = (m: string): m is Module => (MODULES as readonly string[]).includes(m);
const nameOf = (r: Recipient) => r.display_name?.trim() || r.full_name;

/** Latest occurred_at per category, formatted as a wall-clock time. */
function lastLoggedByCategory(
  entries: ReportEntry[],
  locale: string,
  timezone: string
): Partial<Record<LogCategory, string>> {
  const latest: Partial<Record<LogCategory, string>> = {};
  for (const e of entries) {
    const prev = latest[e.category];
    if (!prev || e.occurred_at > prev) latest[e.category] = e.occurred_at;
  }
  const out: Partial<Record<LogCategory, string>> = {};
  for (const [cat, iso] of Object.entries(latest) as [LogCategory, string][]) {
    out[cat] = formatClock(iso, locale, timezone);
  }
  return out;
}

/** Caregiver tiles: the latest entry per category, with the logger's first
 *  name when it wasn't the viewer (spec §1.7). */
function lastLoggedWithContributor(
  entries: ReportEntry[],
  viewerId: string,
  locale: string,
  timezone: string
): Partial<Record<LogCategory, LastLogged>> {
  const latest: Partial<Record<LogCategory, ReportEntry>> = {};
  for (const e of entries) {
    const prev = latest[e.category];
    if (!prev || e.occurred_at > prev.occurred_at) latest[e.category] = e;
  }
  const out: Partial<Record<LogCategory, LastLogged>> = {};
  for (const [cat, e] of Object.entries(latest) as [LogCategory, ReportEntry][]) {
    out[cat] = {
      time: formatClock(e.occurred_at, locale, timezone),
      by: e.contributor_id === viewerId ? undefined : firstName(e.contributor_name) || undefined,
    };
  }
  return out;
}

const MINUTE_MS = 60_000;

/** Whole minutes from an ISO time until now; 0 for a clock-skewed future time. */
const minutesSince = (iso: string) => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / MINUTE_MS));

/** "14:00" → "14.00" in Indonesian, as formatClock renders times. */
const wallClock = (hhmm: string, locale: string) => (locale === "en" ? hhmm : hhmm.replace(":", "."));

/**
 * Open tasks for the caregiver home: overdue first, then by due date/time.
 * Overdue compares wall-clock strings in the workspace timezone; the TSK-003
 * sweep stays the authority, this is the visual hint.
 */
function todayTasks(tasks: Task[], today: string, nowClock: string, locale: string, dueToday: string): TodayTask[] {
  const now = `${today}T${nowClock}`;
  const dateFmt = new Intl.DateTimeFormat(locale === "en" ? "en-US" : "id-ID", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  return tasks
    .filter((task) => task.status !== "done")
    .map((task) => {
      const due = `${task.due_date}T${task.due_time ?? "23:59"}`;
      const time = task.due_time ? wallClock(task.due_time, locale) : "";
      const dueLabel =
        task.due_date === today
          ? time || dueToday
          : [dateFmt.format(new Date(`${task.due_date}T00:00:00Z`)), time].filter(Boolean).join(" · ");
      return { task, dueLabel, overdue: due < now, sortKey: due };
    })
    .sort((a, b) => Number(b.overdue) - Number(a.overdue) || a.sortKey.localeCompare(b.sortKey))
    .map(({ task, dueLabel, overdue }) => ({ task, dueLabel, overdue }));
}

/** "Bersama …": the owner(s) first, then the other assigned caregivers; never the viewer. */
function careTeamNames(members: Member[], assigned: AssignedCaregiver[], viewerId: string): string[] {
  const username = new Map(members.map((m) => [m.user_id, m.username]));
  const names: string[] = [];
  const add = (id: string, fullName?: string) => {
    if (id === viewerId) return;
    const name = firstName(fullName) || username.get(id);
    if (name && !names.includes(name)) names.push(name);
  };
  for (const m of members) if (m.role === "owner" && m.is_active) add(m.user_id, m.full_name);
  for (const c of assigned) add(c.user_id, c.full_name);
  return names;
}

const SEVERITY_ORDER = ["low", "medium", "high", "emergency"] as const;
function topSeverity(incidents: Incident[]): RecipientTodaySummary["topSeverity"] {
  let top = -1;
  for (const i of incidents) top = Math.max(top, SEVERITY_ORDER.indexOf(i.severity));
  return top >= 0 ? SEVERITY_ORDER[top] : undefined;
}

/**
 * "Hari Ini" — the home screen (DESIGN.md §8.13).
 *
 * Caregiver / viewer (docs/design/hari-ini-pengasuh.md, brand v2): greeting,
 * recipient pills and card, the owner's standing instruction, pastel
 * quick-log tiles that open straight on a category, Catat insiden, the
 * end-of-day summary card, tasks, then today's latest entries. Caregivers
 * get the shift row under the recipient card (option B, 2026-11-28). Owner: one card per recipient with today at a
 * glance, plus who is on duty, and the tasks list.
 */
export default async function DashboardPage({ params, searchParams }: DashboardPageProps) {
  const { locale } = await params;
  const { r: selectedParam } = await searchParams;
  const t = await getTranslations({ locale, namespace: "dashboard" });
  const tToday = await getTranslations({ locale, namespace: "today" });
  const tTasks = await getTranslations({ locale, namespace: "tasks" });

  // Fetched server-side rather than in a client effect. `credentials: "include"`
  // is a browser-only concept — a server fetch has no cookie jar — so the
  // incoming Cookie header is forwarded to the Go API explicitly. This works
  // because cookies are not scoped by port: cl_access, set by the API on
  // localhost:8080, is also sent to the Next server on localhost:3000.
  const forwarded = { Cookie: (await cookies()).toString() };

  let me: MeResponse | null = null;
  let recipients: Recipient[] = [];
  let myTasks: Task[] = [];
  let notifications: Notification[] = [];
  let unreadCount = 0;
  let members: Member[] = [];
  let activeShift: OpenShift | undefined;
  let workspaceTimezone = DEFAULT_TIMEZONE;
  let redirectToLogin = false;
  let loadFailed = false;

  try {
    const res = await authApi.me(undefined, forwarded);
    me = res.data;
    if (!me) loadFailed = true;
  } catch (err) {
    // proxy.ts only checks that a cookie exists; the API is authoritative on
    // whether it is still valid.
    if (err instanceof APIError && err.status === 401) {
      redirectToLogin = true;
    } else {
      console.error("dashboard: /auth/me failed", err);
      loadFailed = true;
    }
  }

  // An owner on an admin-issued temporary password can't use the app until
  // they set their own: the API answers password_change_required everywhere
  // else, so send them straight to the change screen instead of showing a
  // load error (login revamp §4.5).
  const mustChangePassword = me?.auth?.password_change_required ?? false;

  // A user always has at least one workspace once onboarding has run; `active`
  // marks the one to scope this session to.
  const workspace = me?.workspaces.find((w) => w.active) ?? me?.workspaces[0] ?? null;
  const isOwner = workspace?.role === "owner";
  const isViewer = workspace?.role === "viewer";

  if (workspace && !mustChangePassword) {
    try {
      const [activeRes, archivedRes, tasksRes, notifRes, membersRes, settingsRes, shiftRes] = await Promise.all([
        recipientApi.list(workspace.id, forwarded),
        recipientApi.listArchived(workspace.id, forwarded),
        // TSK-002 home-screen section and NOT-002 bell. Non-fatal: a task or
        // notification failure must not blank the home screen.
        taskApi.listMine(workspace.id, forwarded).catch(() => null),
        notificationApi.list(workspace.id, forwarded).catch(() => null),
        // Caregiver home: the care team ("Bersama …") and the caller's own
        // username for the no-recipient state. Non-fatal.
        isOwner ? Promise.resolve(null) : memberApi.list(workspace.id, forwarded).catch(() => null),
        // "Today" and every time on the page are in the workspace's zone
        // (not the server's or the phone's). Non-fatal: falls back to
        // DEFAULT_TIMEZONE.
        workspaceApi.get(workspace.id, forwarded).catch(() => null),
        // SFT-001/002: the caller's open shift for the Hari Ini shift row.
        // 404 is the normal "not on shift" answer, so it is swallowed.
        // Caregivers only: owners never check in, viewers don't care for.
        workspace.role === "caregiver"
          ? shiftApi.getActive(workspace.id, forwarded).catch(() => null)
          : Promise.resolve(null),
      ]);
      // Dedupe by id: the two endpoints are independent queries, so a row that
      // flips is_active between the two round-trips can land in both results.
      // Active wins — it reflects the newer state.
      const byId = new Map<string, Recipient>();
      for (const r of archivedRes.data ?? []) byId.set(r.id, r);
      for (const r of activeRes.data ?? []) byId.set(r.id, r);
      recipients = [...byId.values()];

      myTasks = tasksRes?.data ?? [];
      notifications = notifRes?.data?.notifications ?? [];
      unreadCount = notifRes?.data?.unread_count ?? 0;
      members = membersRes?.data ?? [];
      activeShift = shiftRes?.data ?? undefined;
      workspaceTimezone = settingsRes?.data?.timezone ?? DEFAULT_TIMEZONE;
    } catch (err) {
      if (err instanceof APIError && err.status === 401) {
        redirectToLogin = true;
      } else {
        console.error("dashboard: /recipients failed", err);
        loadFailed = true;
      }
    }
  }

  // redirect() works by throwing NEXT_REDIRECT, so it has to run outside the
  // try/catch blocks above or they would swallow it.
  if (redirectToLogin) redirect(`/${locale}/login`);
  if (mustChangePassword) redirect(`/${locale}/change-password`);

  const today = dayInTimezone(new Date(), workspaceTimezone);
  const todayLabel = new Intl.DateTimeFormat(locale === "en" ? "en-US" : "id-ID", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: workspaceTimezone,
  }).format(new Date());

  const active = recipients.filter((r) => r.is_active);
  const displayName = me?.user.full_name?.trim() || me?.user.email.split("@")[0] || "";

  // ── Today's data ────────────────────────────────────────────────────────
  // Every fetch below is non-fatal: a missing timeline must not blank the
  // home screen, it just shows fewer numbers.
  const selected = isOwner ? undefined : (active.find((r) => r.id === selectedParam) ?? active[0]);
  let selectedEntries: ReportEntry[] = [];
  let selectedIncidents: Incident[] = [];
  let standingNote = "";
  let assigned: AssignedCaregiver[] = [];
  let summaries: RecipientTodaySummary[] = [];
  let onDuty: string[] = [];

  if (workspace && selected) {
    const [entriesRes, incidentsRes, notesRes, assignedRes] = await Promise.allSettled([
      recipientApi.getTimeline(workspace.id, selected.id, today, forwarded),
      incidentApi.listForRecipient(workspace.id, selected.id, today, forwarded),
      api.get<ParentNote[]>(`/api/v1/recipients/${selected.id}/notes`, {
        "X-Workspace-ID": workspace.id,
        ...forwarded,
      }),
      assignmentApi.list(workspace.id, selected.id, forwarded),
    ]);
    if (assignedRes.status === "fulfilled") assigned = assignedRes.value.data ?? [];
    if (entriesRes.status === "fulfilled") selectedEntries = entriesRes.value.data ?? [];
    if (incidentsRes.status === "fulfilled") selectedIncidents = incidentsRes.value.data ?? [];
    if (notesRes.status === "fulfilled") {
      standingNote =
        (notesRes.value.data ?? []).find((n) => n.note_type === "standing")?.content.trim() ?? "";
    }
  }

  if (workspace && isOwner && active.length > 0) {
    const perRecipient = await Promise.all(
      active.map(async (r) => {
        const [entriesRes, incidentsRes] = await Promise.allSettled([
          recipientApi.getTimeline(workspace.id, r.id, today, forwarded),
          incidentApi.listForRecipient(workspace.id, r.id, today, forwarded),
        ]);
        const entries = entriesRes.status === "fulfilled" ? (entriesRes.value.data ?? []) : [];
        const incidents = incidentsRes.status === "fulfilled" ? (incidentsRes.value.data ?? []) : [];
        const last = lastLoggedByCategory(entries, locale, workspaceTimezone);
        return {
          id: r.id,
          name: nameOf(r),
          lastMeal: last.meal,
          lastMedication: last.medication,
          entryCount: entries.length,
          incidentCount: incidents.length,
          topSeverity: topSeverity(incidents),
        } satisfies RecipientTodaySummary;
      })
    );
    summaries = perRecipient;
    // Shifts are workspace-wide (a caregiver isn't on shift "for" one
    // recipient), so who is on duty is one line in the hero, not per card.
    const shifts = await shiftApi.list(workspace.id, { date: today }, forwarded).catch(() => null);
    onDuty = [
      ...new Set((shifts?.data ?? []).filter((s) => !s.checked_out_at).map((s) => s.caregiver_name)),
    ];
  }

  const recentEntries = [...selectedEntries]
    .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at))
    .slice(0, RECENT_ENTRIES);

  const bell = workspace && (
    <div className="shrink-0">
      <NotificationBell
        workspaceId={workspace.id}
        locale={locale}
        initial={notifications}
        initialUnread={unreadCount}
      />
    </div>
  );

  const loadError = (
    <div role="alert" className="card flex flex-col items-center gap-3 py-8 text-center">
      <span
        aria-hidden="true"
        className="flex h-16 w-16 items-center justify-center rounded-full bg-[var(--color-error-soft)] text-[var(--color-error-ink)]"
      >
        <CloudOff size={32} />
      </span>
      <h2 className="text-lg font-semibold text-[var(--color-text)]">{tToday("loadErrorTitle")}</h2>
      <p className="text-base text-[var(--color-text-muted)]">{tToday("loadErrorBody")}</p>
      <Link href={`/${locale}/dashboard`} className="btn-base btn-primary touch-target mt-2">
        {tToday("retry")}
      </Link>
    </div>
  );

  /**
   * Caregiver and viewer home (docs/design/hari-ini-pengasuh.md, brand v2
   * variant A): greeting on the cream page, recipient pills, the recipient
   * card, the owner's instruction, Catat cepat, tasks, then today's entries.
   * A plain render function (not a component) that closes over the data
   * fetched above, to keep the page's JSX readable.
   */
  function renderCaregiverHome() {
    const viewerId = me?.user.id ?? "";
    const writer = !isViewer;
    const nowClock = clockInTimezone(new Date(), workspaceTimezone);
    const recipientName = selected ? nameOf(selected) : "";
    const age = selected ? ageBetween(selected.date_of_birth, today) : undefined;
    const ageLabel = !age
      ? ""
      : age.years > 0
        ? tToday("ageYears", { count: age.years })
        : age.months > 0
          ? tToday("ageMonths", { count: age.months })
          : tToday("ageNewborn");
    const team = careTeamNames(members, assigned, viewerId);
    const ownUsername = members.find((m) => m.user_id === viewerId)?.username;
    const tasks = writer ? todayTasks(myTasks, today, nowClock, locale, tTasks("dueToday")) : [];
    // Latest day-end summary entry today, by anyone (spec §0 "Sudah diisi · {time}").
    const lastSummary = selectedEntries
      .filter((e) => e.is_summary)
      .reduce<string | undefined>((latest, e) => (!latest || e.occurred_at > latest ? e.occurred_at : latest), undefined);
    const summaryFiledAt = lastSummary ? formatClock(lastSummary, locale, workspaceTimezone) : undefined;

    return (
      <>
        <section className="mx-auto max-w-5xl px-5 pt-2 md:px-6 md:pt-8">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0 flex-1">
              <p className="text-base text-[var(--color-text-muted)]">{todayLabel}</p>
              <h1 className="mt-1 text-[22px] leading-[1.3] font-bold wrap-anywhere text-[var(--color-text)]">
                {tToday("greeting", { period: dayPeriod(nowClock), name: firstName(displayName) })}
              </h1>
              {selected && (
                <p className="mt-1 text-base wrap-anywhere text-[var(--color-text-muted)]">
                  {tToday("subline", { name: recipientName })}
                </p>
              )}
            </div>
            {bell}
          </div>
        </section>

        <main className="mx-auto max-w-5xl space-y-6 px-5 py-6 md:px-6">
          {loadFailed ? (
            loadError
          ) : !workspace || !selected ? (
            <div className="card flex flex-col items-center gap-3 py-8 text-center">
              <span
                aria-hidden="true"
                className="flex h-24 w-24 items-center justify-center rounded-full bg-[var(--color-accent-soft)] text-[var(--color-accent-ink)]"
              >
                <UserRound size={48} strokeWidth={1.75} />
              </span>
              <h2 className="text-lg font-semibold text-[var(--color-text)]">{tToday("noRecipientTitle")}</h2>
              <p className="text-base text-[var(--color-text-muted)]">{tToday("noRecipientBody")}</p>
              <Link href={`/${locale}/dashboard`} className="btn-base btn-primary touch-target mt-2">
                {tToday("checkAgain")}
              </Link>
              {ownUsername && (
                <p className="text-base text-[var(--color-text-muted)]">
                  {tToday("signedInAs", { username: ownUsername })}
                </p>
              )}
            </div>
          ) : (
            <>
              {active.length > 1 && (
                <nav aria-label={tToday("switcherLabel")}>
                  <ul className="-mx-5 flex gap-2 overflow-x-auto px-5 py-1.5 md:mx-0 md:px-0">
                    {active.map((r) => {
                      const on = r.id === selected.id;
                      const name = nameOf(r);
                      return (
                        <li key={r.id} className="shrink-0">
                          <Link
                            href={`/${locale}/dashboard?r=${r.id}`}
                            aria-current={on ? "true" : undefined}
                            aria-label={name}
                            className={`inline-flex min-h-11 max-w-48 items-center rounded-full px-4 text-base font-medium ${
                              on
                                ? "bg-[var(--color-accent)] text-[var(--color-text-inverse)]"
                                : "bg-[var(--color-surface)] text-[var(--color-text)] shadow-[var(--shadow-xs)]"
                            }`}
                          >
                            <span className="truncate">{name}</span>
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                </nav>
              )}

              {/* Recipient card → the recipient page (Linimasa). */}
              <Link
                href={`/${locale}/recipients/${selected.id}`}
                aria-label={tToday("openTimeline", { name: recipientName })}
                data-testid="home-recipient-card"
                className="flex items-center gap-4 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-4 shadow-[var(--shadow-sm)]"
              >
                <span
                  aria-hidden="true"
                  className="flex h-16 w-16 shrink-0 items-center justify-center rounded-lg bg-linear-to-br from-[var(--color-highlight-soft)] to-[var(--color-highlight)] font-heading text-2xl font-bold text-[var(--color-highlight-ink)]"
                >
                  {recipientName.trim().charAt(0).toUpperCase()}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-heading text-xl font-bold wrap-anywhere text-[var(--color-text)]">
                    {recipientName}
                  </span>
                  {ageLabel && (
                    <span className="block text-base text-[var(--color-text-muted)]">{ageLabel}</span>
                  )}
                  {team.length > 0 && (
                    <span className="block text-base wrap-anywhere text-[var(--color-text-muted)]">
                      {tToday("careTeam", { names: joinNames(team, tToday("namesAnd")) })}
                    </span>
                  )}
                </span>
                <ChevronRight size={22} aria-hidden="true" className="shrink-0 text-[var(--color-text-muted)]" />
              </Link>

              {workspace.role === "caregiver" && (
                <ShiftRow
                  workspaceId={workspace.id}
                  caregiverId={viewerId}
                  timezone={workspaceTimezone}
                  active={
                    activeShift
                      ? {
                          checkedInAt: activeShift.checked_in_at,
                          elapsedMinutes: minutesSince(activeShift.checked_in_at),
                        }
                      : undefined
                  }
                />
              )}

              {isViewer && (
                <p className="flex items-start gap-3 rounded-lg bg-[var(--color-info-soft)] p-4 text-base text-[var(--color-info-ink)]">
                  <Info size={20} aria-hidden="true" className="mt-0.5 shrink-0" />
                  <span>
                    {tToday.rich("viewerBanner", {
                      name: recipientName,
                      b: (chunks) => <strong className="font-semibold">{chunks}</strong>,
                    })}
                  </span>
                </p>
              )}

              {standingNote && <StandingInstruction text={standingNote} />}

              {writer && (
                <QuickLog
                  recipientId={selected.id}
                  workspaceId={workspace.id}
                  modules={(selected.enabled_modules ?? []).filter(isModule)}
                  lastLogged={lastLoggedWithContributor(selectedEntries, viewerId, locale, workspaceTimezone)}
                  summaryFiledAt={summaryFiledAt}
                />
              )}

              {tasks.length > 0 && (
                <TodayTasks
                  workspaceId={workspace.id}
                  tasks={tasks}
                  allHref={`/${locale}/recipients/${selected.id}?tab=tasks`}
                />
              )}

              <section aria-labelledby="recent-heading">
                <div className="mb-3 flex items-center justify-between gap-3">
                  <h2 id="recent-heading" className="text-xl font-semibold text-[var(--color-text)]">
                    {tToday("recentHeading")}
                  </h2>
                  <Link
                    href={`/${locale}/recipients/${selected.id}`}
                    className="touch-target inline-flex items-center px-2 text-base font-medium text-[var(--color-accent)]"
                  >
                    {tToday("seeAll")}
                  </Link>
                </div>
                {recentEntries.length === 0 && selectedIncidents.length === 0 ? (
                  <p className="card text-base text-[var(--color-text-muted)]">{tToday("emptyToday")}</p>
                ) : (
                  <TimelineList
                    entries={recentEntries}
                    incidents={selectedIncidents}
                    isOwner={false}
                    workspaceId={workspace.id}
                    timezone={workspaceTimezone}
                  />
                )}
              </section>
            </>
          )}
        </main>
      </>
    );
  }

  return (
    <div className="min-h-screen bg-[var(--color-bg)] pb-24 md:pb-0">
      <AppHeader locale={locale} tone="accent" />

      {!me ? (
        <main className="mx-auto max-w-5xl px-5 py-8 md:px-6">{loadError}</main>
      ) : isOwner ? (
        <>
          {/* Owner header: greeting, who is on duty, the bell. The owner
              home has its own spec (hari-ini-pengelola.md), not built yet. */}
          <section className="mx-auto max-w-5xl px-5 pt-2 pb-2 md:px-6 md:pt-8">
            <div className="flex items-start justify-between gap-4">
              {/* min-w-0 + wrap-anywhere: a name with no spaces must not
                  push the bell off a 360px screen. */}
              <div className="min-w-0 flex-1">
                <h1 className="text-2xl font-bold wrap-anywhere text-[var(--color-text)]">
                  {tToday("greetingOwner", { name: displayName })}
                </h1>
                <p className="mt-1 text-base text-[var(--color-text-muted)]">{todayLabel}</p>
                <p className="mt-1 text-base wrap-anywhere text-[var(--color-text-muted)]">
                  {onDuty.length > 0
                    ? tToday("onDuty", { names: onDuty.join(", ") })
                    : tToday("nobodyOnDuty")}
                </p>
              </div>
              {bell}
            </div>
          </section>

          <main className="mx-auto max-w-5xl space-y-8 px-5 py-6 md:px-6">
            {loadFailed ? (
              loadError
            ) : (
              <>
                {/* Owner: today at a glance, one card per recipient. The
                    full list (with archive/restore) is the Terawat tab. */}
                <section aria-labelledby="recipients-heading">
                  <h2 id="recipients-heading" className="mb-3 text-xl font-semibold text-[var(--color-text)]">
                    {t("recipientsHeading")}
                  </h2>
                  {active.length === 0 ? (
                    <EmptyState />
                  ) : (
                    <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
                      {summaries.map((s) => (
                        <li key={s.id}>
                          <RecipientTodayCard summary={s} />
                        </li>
                      ))}
                    </ul>
                  )}
                </section>

                {/* TSK-002: the caller's tasks, sorted by due time. */}
                {workspace && (
                  <HomeTasks workspaceId={workspace.id} locale={locale} tasks={myTasks} isOwner />
                )}
              </>
            )}
          </main>
        </>
      ) : (
        renderCaregiverHome()
      )}
    </div>
  );

}
