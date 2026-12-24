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
import { EmptyRecipients } from "@/components/ui/EmptyRecipients";
import { QuickLog, TodayDoses, type LastLogged } from "./today-client";
import { HealthLoadError } from "../recipients/[id]/health-section";
import { medicationApi, type DoseView } from "@/lib/medication";
import { OwnerToday, type OwnerTodayProps } from "./owner-today";
import { NotificationBell } from "@/components/ui/NotificationBell";
import { ShiftRow } from "@/components/ui/ShiftRow";
import { shiftsLocked } from "@/lib/plan-gates";
import { StandingInstruction } from "@/components/ui/StandingInstruction";
import { TodayTasks } from "@/components/ui/TodayTasks";
import { TimelineRail } from "../recipients/[id]/timeline-rail";
import { RecipientAvatar } from "@/components/ui/RecipientAvatar";
import { contributorTones } from "@/lib/contributors";
import { openTasks } from "@/lib/tasks";
import { DEFAULT_TIMEZONE, formatClock } from "@/lib/format-time";
import { dayInTimezone, shiftDay } from "@/lib/day";
import { ageFrom } from "@/lib/recipient-details";
import { alreadyLoggedByOthers } from "@/lib/already-logged";
import { clockInTimezone, dayPeriod, firstName, joinNames, ownerToNotify } from "@/lib/today";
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
// An unacknowledged incident from the last week counts as open on the owner home.
const OPEN_INCIDENT_DAYS = 6;
// Must match MAX_PILLS in owner-today.tsx: more recipients than this use "Lainnya".
const MAX_SWITCHER_PILLS = 3;

/** Whole minutes from an ISO time until now; 0 for a clock-skewed future time. */
const minutesSince = (iso: string) => Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / MINUTE_MS));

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
  const tToday = await getTranslations({ locale, namespace: "today" });
  const tTasks = await getTranslations({ locale, namespace: "tasks" });
  const tHealth = await getTranslations({ locale, namespace: "health" });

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
  let workspacePlan = "";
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
        // The care team ("Bersama …" / "dirawat …") and, for caregivers, the
        // caller's own username for the no-recipient state. Non-fatal.
        memberApi.list(workspace.id, forwarded).catch(() => null),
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
      workspacePlan = settingsRes?.data?.plan ?? "";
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
  const selected = active.find((r) => r.id === selectedParam) ?? active[0];
  let selectedEntries: ReportEntry[] = [];
  let selectedEntriesFailed = false;
  let selectedIncidents: Incident[] = [];
  let standingNote = "";
  // null = the doses failed to load (shown as an error, never as "no doses").
  let todayDoses: DoseView[] | null = [];
  let assigned: AssignedCaregiver[] = [];
  let openIncidents: Incident[] = [];
  const pickerStats: OwnerTodayProps["pickerStats"] = {};

  if (workspace && selected) {
    const [entriesRes, incidentsRes, notesRes, assignedRes, dosesRes] = await Promise.allSettled([
      recipientApi.getTimeline(workspace.id, selected.id, today, forwarded),
      incidentApi.listForRecipient(workspace.id, selected.id, today, forwarded),
      api.get<ParentNote[]>(`/api/v1/recipients/${selected.id}/notes`, {
        "X-Workspace-ID": workspace.id,
        ...forwarded,
      }),
      assignmentApi.list(workspace.id, selected.id, forwarded),
      // The caregiver's "Obat hari ini" card (PRD §6.12). A failure shows a
      // load error in its place; the rest of Hari Ini still works.
      workspace.role === "caregiver"
        ? medicationApi.doses(workspace.id, selected.id, "", forwarded)
        : Promise.resolve({ data: [] as DoseView[] }),
    ]);
    if (dosesRes.status === "fulfilled") todayDoses = dosesRes.value.data ?? [];
    else {
      todayDoses = null;
      console.error("today: doses load failed", dosesRes.reason instanceof APIError ? dosesRes.reason.code : dosesRes.reason);
    }
    if (assignedRes.status === "fulfilled") assigned = assignedRes.value.data ?? [];
    if (entriesRes.status === "fulfilled") selectedEntries = entriesRes.value.data ?? [];
    else selectedEntriesFailed = true;
    if (incidentsRes.status === "fulfilled") selectedIncidents = incidentsRes.value.data ?? [];
    if (notesRes.status === "fulfilled") {
      standingNote =
        (notesRes.value.data ?? []).find((n) => n.note_type === "standing")?.content.trim() ?? "";
    }
  }

  if (workspace && isOwner && active.length > 0) {
    // Owner: unacknowledged incidents of the last week (an incident stays
    // "open" until the owner acknowledges it), and, when the pills overflow
    // into "Lainnya", today's entry count per recipient for the picker.
    const openRes = await incidentApi
      .list(workspace.id, { from: shiftDay(today, -OPEN_INCIDENT_DAYS), to: today }, forwarded)
      .catch(() => null);
    const open = (openRes?.data ?? []).filter((i) => !i.acknowledged_at);
    openIncidents = open
      .filter((i) => i.recipient_id === selected?.id)
      .sort((a, b) => b.severity_rank - a.severity_rank || b.occurred_at.localeCompare(a.occurred_at));
    if (active.length > MAX_SWITCHER_PILLS) {
      const counts = await Promise.all(
        active.map((r) =>
          r.id === selected?.id
            ? Promise.resolve(selectedEntries.length)
            : recipientApi
                .getTimeline(workspace.id, r.id, today, forwarded)
                .then((res) => res.data?.length ?? 0)
                .catch(() => 0)
        )
      );
      active.forEach((r, i) => {
        const mine = open.filter((x) => x.recipient_id === r.id).sort((a, b) => b.severity_rank - a.severity_rank);
        pickerStats[r.id] = { entries: counts[i], openIncidents: mine.length, topSeverity: mine[0]?.severity };
      });
    }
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
    const age = selected ? ageFrom(selected.date_of_birth, today) : null;
    const ageLabel = !age
      ? ""
      : age.unit === "years"
        ? tToday("ageYears", { count: age.count })
        : age.count > 0
          ? tToday("ageMonths", { count: age.count })
          : tToday("ageNewborn");
    const team = careTeamNames(members, assigned, viewerId);
    const ownUsername = members.find((m) => m.user_id === viewerId)?.username;
    const tasks = writer ? openTasks(myTasks, today, nowClock, locale, tTasks("dueToday")) : [];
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
                <RecipientAvatar
                  name={recipientName}
                  photoUrl={selected.photo_url}
                  className="h-16 w-16 rounded-lg"
                  initialClassName="bg-linear-to-br from-[var(--color-highlight-soft)] to-[var(--color-highlight)] font-heading text-2xl font-bold text-[var(--color-highlight-ink)]"
                />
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

              {/* Shifts are Pro only; a shift opened before a downgrade can still be ended. */}
              {workspace.role === "caregiver" && (activeShift || !shiftsLocked(workspacePlan)) && (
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

              {workspace.role === "caregiver" && todayDoses === null && (
                <section aria-labelledby="today-doses-heading" className="space-y-3" data-testid="today-doses">
                  <h2 id="today-doses-heading" className="text-xl font-semibold wrap-anywhere text-[var(--color-text)]">
                    {tHealth("todayCardTitle", { name: recipientName })}
                  </h2>
                  <HealthLoadError label={tHealth("dosesLoadError")} retry={tHealth("retry")} />
                </section>
              )}

              {workspace.role === "caregiver" && todayDoses !== null && todayDoses.length > 0 && (
                <TodayDoses
                  doses={todayDoses}
                  recipientName={recipientName}
                  workspaceId={workspace.id}
                  recipientId={selected.id}
                  viewerId={viewerId}
                  timezone={workspaceTimezone}
                />
              )}

              {writer && (
                <QuickLog
                  recipientId={selected.id}
                  recipientName={recipientName}
                  workspaceId={workspace.id}
                  modules={(selected.enabled_modules ?? []).filter(isModule)}
                  lastLogged={lastLoggedWithContributor(selectedEntries, viewerId, locale, workspaceTimezone)}
                  alreadyLogged={alreadyLoggedByOthers(selectedEntries, viewerId, locale, workspaceTimezone)}
                  ownerName={ownerToNotify(members, viewerId)}
                  timezone={workspaceTimezone}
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
                  <TimelineRail
                    entries={recentEntries}
                    incidents={selectedIncidents}
                    shifts={[]}
                    timezone={workspaceTimezone}
                    viewerId={viewerId}
                    tones={Object.fromEntries(contributorTones(members))}
                    roles={Object.fromEntries(members.map((m) => [m.user_id, m.role]))}
                    isOwner={false}
                    isToday
                    canWrite={writer}
                    workspaceId={workspace.id}
                    recipientId={selected.id}
                    recipientName={recipientName}
                    modules={(selected.enabled_modules ?? []).filter(isModule)}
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
      ) : isOwner && workspace && selected && !loadFailed ? (
        <OwnerToday
          locale={locale}
          workspaceId={workspace.id}
          timezone={workspaceTimezone}
          today={today}
          todayLabel={todayLabel}
          ownerName={displayName}
          bell={bell}
          recipients={active}
          selected={selected}
          entries={selectedEntriesFailed ? undefined : selectedEntries}
          openIncidents={openIncidents}
          carers={careTeamNames([], assigned, me.user.id)}
          pickerStats={pickerStats}
          tasks={openTasks(myTasks, today, clockInTimezone(new Date(), workspaceTimezone), locale, tTasks("dueToday"))}
        />
      ) : isOwner ? (
        <>
          {/* Owner with no recipient yet, or a failed load: greeting + the
              onboarding prompt or the error card. */}
          <section className="mx-auto max-w-5xl px-5 pt-2 md:px-6 md:pt-8">
            <div className="flex items-start justify-between gap-4">
              <h1 className="min-w-0 flex-1 text-[22px] leading-[1.3] font-bold wrap-anywhere text-[var(--color-text)]">
                {tToday("greetingOwner", { name: firstName(displayName) })}
              </h1>
              {bell}
            </div>
          </section>
          <main className="mx-auto max-w-5xl px-5 py-6 md:px-6">{loadFailed ? loadError : <EmptyRecipients locale={locale} canAdd={!isViewer} />}</main>
        </>
      ) : (
        renderCaregiverHome()
      )}
    </div>
  );

}
