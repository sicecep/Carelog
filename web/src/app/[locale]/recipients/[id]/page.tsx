import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { CircleAlert, Info, Lock, NotebookPen, Pin, UserRound } from "lucide-react";
import {
  api,
  APIError,
  assignmentApi,
  authApi,
  incidentApi,
  memberApi,
  recipientApi,
  shiftApi,
  taskApi,
  workspaceApi,
  type AssignedCaregiver,
  type Incident,
  type Member,
  type Recipient,
  type ReportEntry,
  type ShiftRow,
  type Task,
} from "@/lib/api-client";
import { PLAN_LIMITS } from "@/lib/constants.generated";

interface ParentNote {
  note_type: "standing" | "daily";
  content: string;
}
import { RecipientTabs, type RecipientTab } from "./recipient-tabs";
import { HealthSection } from "./health-section";
import { healthApi, type HealthOverview } from "@/lib/health";
import { chartsApi, type ChartIndex } from "@/lib/charts";
import { medicationApi, type DoseView } from "@/lib/medication";
import { DetailActions } from "./detail-actions";
import { alreadyLoggedByOthers } from "@/lib/already-logged";
import { clockInTimezone, firstName, ownerToNotify } from "@/lib/today";
import { contributorTones } from "@/lib/contributors";
import { formatClock } from "@/lib/format-time";
import { DaySummaryTrigger, DetailHeader } from "./detail-sections";
import { TimelineExportSheet } from "@/components/ui/TimelineExportSheet";
import { TimelineRail } from "./timeline-rail";
import { RetryButton } from "./retry-button";
import { AppHeader } from "@/components/ui/AppHeader";
import { CategoryFilterChip } from "@/components/ui/CategoryFilterChip";
import { CATEGORY_ORDER } from "@/components/ui/CategoryIcon";
import { ContributorChips } from "@/components/ui/ContributorChips";
import { DateNav } from "@/components/ui/DateNav";
import { InstructionCards } from "@/components/ui/InstructionCards";
import { CareTeam } from "@/components/ui/CareTeam";
import { RecipientTasks } from "@/components/ui/RecipientTasks";
import { doneThisWeek, openTasks } from "@/lib/tasks";
import { dayInTimezone, shiftDay } from "@/lib/day";

interface RecipientPageProps {
  params: Promise<{ locale: string; id: string }>;
  searchParams: Promise<{ date?: string; contributor?: string; category?: string; tab?: string }>;
}

export default async function RecipientDetailPage({
  params,
  searchParams,
}: RecipientPageProps) {
  const { locale, id } = await params;
  const {
    date: dateParam,
    contributor: contributorParam,
    category: categoryParam,
    tab: tabParam,
  } = await searchParams;
  // Sections behind a segmented control (UI revamp phase 3). Plain links, so
  // each is a shareable URL and the back button works. Viewers get a
  // Kesehatan tab with charts only.
  const requestedTab: RecipientTab =
    tabParam === "profile" || tabParam === "tasks" || tabParam === "health" ? tabParam : "timeline";
  const t = await getTranslations({ locale, namespace: "recipients" });
  const tTimeline = await getTranslations({ locale, namespace: "timeline" });
  const tCategories = await getTranslations({ locale, namespace: "reports.categories" });
  const tTasks = await getTranslations({ locale, namespace: "tasks" });

  // Server Component fetch: forward the incoming Cookie header explicitly —
  // a server-side fetch has no cookie jar (same pattern as the dashboard).
  const forwarded = { Cookie: (await cookies()).toString() };

  let recipient: Recipient | null = null;
  let entries: ReportEntry[] = [];
  let incidents: Incident[] = [];
  let workspaceId: string | null = null;
  let isOwner = false;
  let canWrite = false;
  let assignments: AssignedCaregiver[] = [];
  let members: Member[] = [];
  let tasks: Task[] = [];
  let shifts: ShiftRow[] = [];
  let standingNote = "";
  let dailyNote = "";
  let role = "";
  let workspaceTimezone = "Asia/Jakarta";
  let currentUserId = "";
  let redirectToLogin = false;
  let notFound = false;
  let loadFailed = false;
  // RPT-003 / OWN-009 date browsing state.
  let today = new Date().toISOString().slice(0, 10);
  let viewDate = today;
  let minDate: string | undefined;
  // Linimasa PDF export: the plan's window and whether the plan has it.
  let historyDays: number | null = null;
  let exportAllowed = true;
  let historyGated = false;
  // Kesehatan tab: fetched only when it is open. null = failed to load.
  let healthOverview: HealthOverview | null = null;
  let healthDoses: DoseView[] | null = null;
  let chartIndex: ChartIndex | null = null;

  try {
    const me = await authApi.me(undefined, forwarded);
    const workspace =
      me.data?.workspaces.find((w) => w.active) ?? me.data?.workspaces[0] ?? null;
    if (!workspace) redirect(`/${locale}/dashboard`);
    workspaceId = workspace.id;
    isOwner = workspace.role === "owner";
    role = workspace.role;
    // CGR-007: the day-end summary trigger is a writer control — the API
    // 403s viewers, so the button is hidden (not disabled) for them.
    canWrite = workspace.role === "owner" || workspace.role === "caregiver";
    currentUserId = me.data?.user.id ?? "";

    // RPT-003: plan + timezone drive both "today" and the reachable window.
    // A failure here must not break the page — fall back to unlimited
    // browsing and let the API be the authority (it gates server-side).
    try {
      const wsRes = await workspaceApi.get(workspace.id, forwarded);
      const ws = wsRes.data;
      if (ws) {
        today = dayInTimezone(new Date(), ws.timezone);
        workspaceTimezone = ws.timezone;
        const limit = PLAN_LIMITS[ws.plan as keyof typeof PLAN_LIMITS];
        // Unknown plans fail open, like the API.
        historyDays = limit?.historyDays ?? null;
        exportAllowed = limit?.timelineExport ?? true;
        if (historyDays != null) {
          // Window is inclusive of today, so N days reaches back N-1.
          minDate = shiftDay(today, -(historyDays - 1));
        }
      }
    } catch (err) {
      console.error("recipient detail: workspace load failed", err);
    }

    // Clamp the requested date: a malformed or future ?date= should land on
    // today rather than rendering an empty page with a broken nav.
    viewDate =
      dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam) && dateParam <= today
        ? dateParam
        : today;

    const res = await recipientApi.get(workspace.id, id, forwarded);
    recipient = res.data;

    if (recipient) {
      // Timeline, incidents, assignments, members, tasks, and shifts are
      // non-fatal: the profile still renders if any of these fails. Shifts
      // are owner-only on the API — a caregiver's request 403s and the
      // rejection is absorbed here so the timeline continues to render for
      // them without the shift cards.
      const [
        entriesRes,
        incidentsRes,
        assignmentsRes,
        membersRes,
        tasksRes,
        shiftsRes,
        notesRes,
      ] = await Promise.allSettled([
        recipientApi.getTimeline(workspace.id, id, viewDate, forwarded),
        incidentApi.listForRecipient(workspace.id, id, viewDate, forwarded),
        assignmentApi.list(workspace.id, id, forwarded),
        memberApi.list(workspace.id, forwarded),
        taskApi.listForRecipient(workspace.id, id, forwarded),
        isOwner
          ? shiftApi.list(workspace.id, { date: viewDate }, forwarded)
          : // Caregivers don't get the RPT-004 shift cards on the timeline
            // (that is an owner report). Their own active shift is fetched
            // separately below to drive the SFT-001 #4 soft-block.
            Promise.resolve({ data: [] as ShiftRow[] }),
        // Caregivers and viewers read the instructions on the Linimasa;
        // owners edit them on Profil.
        api.get<ParentNote[]>(`/api/v1/recipients/${id}/notes`, { "X-Workspace-ID": workspace.id, ...forwarded }),
      ]);
      if (notesRes.status === "fulfilled") {
        const notes = notesRes.value.data ?? [];
        standingNote = notes.find((n) => n.note_type === "standing")?.content.trim() ?? "";
        dailyNote = notes.find((n) => n.note_type === "daily")?.content.trim() ?? "";
      }
      if (entriesRes.status === "fulfilled") entries = entriesRes.value.data ?? [];
      if (incidentsRes.status === "fulfilled") incidents = incidentsRes.value.data ?? [];
      if (assignmentsRes.status === "fulfilled") assignments = assignmentsRes.value.data ?? [];
      if (membersRes.status === "fulfilled") members = membersRes.value.data ?? [];
      if (tasksRes.status === "fulfilled") tasks = tasksRes.value.data ?? [];
      if (shiftsRes.status === "fulfilled") shifts = shiftsRes.value.data ?? [];

      // PRD §6.12: the card, medication and vaccines are for the owner and
      // caregivers; viewers get charts only. A failure shows the load error
      // on the tab, never an empty "no allergies" state.
      if (requestedTab === "health") {
        const viewer = role === "viewer";
        const [overviewRes, dosesRes, chartsRes] = await Promise.allSettled([
          viewer ? Promise.resolve({ data: null }) : healthApi.overview(workspace.id, id, forwarded),
          viewer ? Promise.resolve({ data: [] }) : medicationApi.doses(workspace.id, id, "", forwarded),
          chartsApi.index(workspace.id, id, forwarded),
        ]);
        if (chartsRes.status === "fulfilled") chartIndex = chartsRes.value.data;
        else console.error("recipient detail: chart index load failed", chartsRes.reason instanceof APIError ? chartsRes.reason.code : chartsRes.reason);
        if (overviewRes.status === "fulfilled") healthOverview = overviewRes.value.data;
        else console.error("recipient detail: health overview load failed", overviewRes.reason instanceof APIError ? overviewRes.reason.code : overviewRes.reason);
        if (dosesRes.status === "fulfilled") healthDoses = dosesRes.value.data ?? [];
        else console.error("recipient detail: doses load failed", dosesRes.reason instanceof APIError ? dosesRes.reason.code : dosesRes.reason);
      }


      // The API is the authority on the history window: a 403 here means the
      // requested day is behind the plan's paywall. Detected from the real
      // rejection rather than trusting the client-side minDate, so a stale
      // plan constant can never leak data the server refused.
      const gatedReason = (r: PromiseSettledResult<unknown>) =>
        r.status === "rejected" &&
        r.reason instanceof APIError &&
        r.reason.status === 403 &&
        r.reason.code === "upgrade_required";
      historyGated = gatedReason(entriesRes) || gatedReason(incidentsRes);
    }
  } catch (err) {
    if (err instanceof APIError && err.status === 401) {
      redirectToLogin = true;
    } else if (err instanceof APIError && (err.status === 404 || err.status === 403)) {
      // Archived, deleted, or no longer assigned: one "can't open" state
      // (recipient-page.md §5), never a retry that can't succeed.
      notFound = true;
    } else {
      console.error("recipient detail: load failed", err);
      loadFailed = true;
    }
  }

  const tab: RecipientTab = requestedTab;

  // redirect() throws NEXT_REDIRECT — must run outside try/catch.
  if (redirectToLogin) redirect(`/${locale}/login`);

  // Category filter (hari-ini-pengelola.md §1.6: the owner Hari Ini tiles
  // land here filtered). An unknown ?category= falls back to everything,
  // like a stale ?contributor=. Incidents and shift cards carry no log
  // category, so a category view hides them: "show me only meals".
  const activeCategory = CATEGORY_ORDER.find((c) => c === categoryParam);
  const categoryEntries = activeCategory
    ? entries.filter((e) => e.category === activeCategory)
    : entries;
  const categoryIncidents = activeCategory ? [] : incidents;
  const visibleShifts = activeCategory ? [] : shifts;

  // RPT-002: derive contributor chips from the day's actual activity.
  // Building this from the SAME payload the timeline renders keeps the
  // chip set impossible to disagree with the entries below (no ghost chip
  // for a contributor whose entries were filtered out server-side, no
  // missing chip for a contributor whose entry is visible). Order by first
  // occurrence so the chips read chronologically alongside the timeline.
  const tones = Object.fromEntries(contributorTones(members));
  const roles = Object.fromEntries(members.map((m) => [m.user_id, m.role]));
  const contributors: Array<{ id: string; name: string; tone?: (typeof tones)[string] }> = [];
  const seenContribIds = new Set<string>();
  for (const e of categoryEntries) {
    if (!e.contributor_id || seenContribIds.has(e.contributor_id)) continue;
    seenContribIds.add(e.contributor_id);
    contributors.push({ id: e.contributor_id, name: e.contributor_name });
  }
  for (const i of categoryIncidents) {
    if (!i.reporter_id || seenContribIds.has(i.reporter_id)) continue;
    seenContribIds.add(i.reporter_id);
    contributors.push({ id: i.reporter_id, name: i.reporter_name ?? "" });
  }
  for (const sh of visibleShifts) {
    if (!sh.caregiver_id || seenContribIds.has(sh.caregiver_id)) continue;
    seenContribIds.add(sh.caregiver_id);
    contributors.push({ id: sh.caregiver_id, name: sh.caregiver_name });
  }
  // Chips read "Anda" for the viewer and first names otherwise, each with
  // the person's contributor colour.
  for (const c of contributors) {
    c.tone = tones[c.id] ?? (roles[c.id] === "owner" ? "owner" : "c5");
    c.name = c.id === currentUserId ? t("you") : firstName(c.name) || c.name;
  }

  // Filter the timeline to the selected contributor. A ?contributor= that
  // doesn't match anyone falls back to "All" — a stale shared URL should
  // not render an empty page it can't recover from with the UI alone.
  const activeContributorId =
    contributorParam && seenContribIds.has(contributorParam)
      ? contributorParam
      : undefined;
  const filteredEntries = activeContributorId
    ? categoryEntries.filter((e) => e.contributor_id === activeContributorId)
    : categoryEntries;
  const filteredIncidents = activeContributorId
    ? categoryIncidents.filter((i) => i.reporter_id === activeContributorId)
    : categoryIncidents;
  const filteredShifts = activeContributorId
    ? visibleShifts.filter((sh) => sh.caregiver_id === activeContributorId)
    : visibleShifts;

  // "5 catatan · 1 insiden · terakhir 14.05", or with a person filter
  // "Hanya catatan Sari · 3 dari 6" (recipient-page.md §2 row 5).
  const dayTimes = [...filteredEntries.map((e) => e.occurred_at), ...filteredIncidents.map((i) => i.occurred_at)].sort();
  const lastAt = dayTimes[dayTimes.length - 1];
  const activeContributor = contributors.find((c) => c.id === activeContributorId);
  const timelineEmpty = filteredEntries.length === 0 && filteredIncidents.length === 0 && filteredShifts.length === 0;
  const exportButton =
    isOwner && workspaceId && recipient ? (
      <TimelineExportSheet
        workspaceId={workspaceId}
        recipientId={recipient.id}
        recipientName={recipient.display_name?.trim() || recipient.full_name}
        timezone={workspaceTimezone}
        historyDays={historyDays}
        allowed={exportAllowed}
      />
    ) : null;
  const summaryLine = activeContributor
    ? tTimeline("summaryFiltered", {
        name: activeContributor.name,
        n: filteredEntries.length + filteredIncidents.length,
        total: categoryEntries.length + categoryIncidents.length,
      })
    : tTimeline("summary", {
        entries: filteredEntries.length,
        fromSummary: filteredEntries.filter((e) => e.is_summary).length,
        incidents: filteredIncidents.length,
        last: lastAt ? formatClock(lastAt, locale, workspaceTimezone) : "none",
      });
  const showAllHref = `/${locale}/recipients/${id}?date=${viewDate}`;
  const isViewer = role === "viewer";

  // Clearing the category keeps the day and the contributor in view.
  const clearCategoryParams = new URLSearchParams({ date: viewDate });
  if (activeContributorId) clearCategoryParams.set("contributor", activeContributorId);
  const clearCategoryHref = `/${locale}/recipients/${id}?${clearCategoryParams.toString()}`;
  const activeCategoryLabel = activeCategory ? tCategories(activeCategory) : "";

  return (
    <div className="min-h-screen bg-[var(--color-bg)] pb-20 md:pb-0">
      <AppHeader
        locale={locale}
        backHref={`/${locale}/dashboard`}
        backLabel={t("detailBack")}
        title={recipient ? recipient.display_name?.trim() || recipient.full_name : undefined}
      />

      <main className="mx-auto max-w-5xl px-4 py-8 pb-28 sm:px-6">
        {notFound || (!recipient && !loadFailed) ? (
          <div className="card px-6 py-10 text-center" data-testid="recipient-not-found">
            <span
              aria-hidden="true"
              className="mx-auto mb-4 flex h-24 w-24 items-center justify-center rounded-full bg-[var(--color-accent-soft)] text-[var(--color-accent-ink)]"
            >
              <UserRound size={48} />
            </span>
            <h1 className="text-xl font-semibold text-[var(--color-text)]">{t("detailNotFoundTitle")}</h1>
            <p className="mt-2 text-base text-[var(--color-text-muted)]">{t("detailNotFoundBody")}</p>
            <Link href={`/${locale}/dashboard`} className="btn-base btn-primary touch-target mt-6 w-full text-base">
              {t("backToHome")}
            </Link>
          </div>
        ) : loadFailed ? (
          <div role="alert" className="card space-y-4 text-center">
            <p className="flex items-start gap-2 text-left text-base text-[var(--color-error-ink)]">
              <CircleAlert size={22} aria-hidden="true" className="mt-0.5 shrink-0" />
              {t("detailLoadError")}
            </p>
            <RetryButton label={t("retry")} />
          </div>
        ) : recipient ? (
          <>
            <RecipientTabs
              locale={locale}
              recipientId={recipient.id}
              active={tab}
              showHealth
              labels={{
                nav: t("tabsLabel"),
                timeline: t("tabTimeline"),
                profile: t("tabProfile"),
                tasks: t("tabTasks"),
                health: t("tabHealth"),
              }}
            />

            {tab === "profile" && (
              <div className="mt-4 space-y-6">
                <DetailHeader
                  recipient={recipient}
                  today={today}
                  editWorkspaceId={isOwner && workspaceId ? workspaceId : undefined}
                />

                {/* OWN-004 / OWN-005: owners edit the instructions here;
                    everyone else reads them on the Linimasa banner. */}
                {workspaceId && isOwner && (
                  <InstructionCards
                    recipientId={id}
                    workspaceId={workspaceId ?? ""}
                    standing={standingNote}
                    daily={dailyNote}
                  />
                )}

                {/* OWN-008A/B/C/D: who cares for this recipient. */}
                {workspaceId && (
                  <CareTeam
                    recipientId={id}
                    recipientName={recipient.display_name?.trim() || recipient.full_name}
                    workspaceId={workspaceId ?? ""}
                    canManage={isOwner}
                    assigned={assignments}
                    members={members}
                    viewerId={currentUserId}
                  />
                )}
              </div>
            )}

            {/* OWN-006 / TSK-001 / TSK-002: owner assigns tasks to assigned
                caregivers and tracks completion; a caregiver viewing this
                profile can advance their own tasks. Assignable list is the
                active care team, so a task can never be assigned to someone
                who cannot open the profile. */}
            {tab === "tasks" && workspaceId && (
              <div className="mt-4">
                <RecipientTasks
                  recipientId={id}
                  recipientName={recipient.display_name?.trim() || recipient.full_name}
                  workspaceId={workspaceId ?? ""}
                  canManage={isOwner}
                  viewerId={currentUserId}
                  today={today}
                  open={openTasks(tasks, today, clockInTimezone(new Date(), workspaceTimezone), locale, tTasks("today"))}
                  done={doneThisWeek(tasks, today, workspaceTimezone, locale)}
                  assignable={assignments}
                  names={Object.fromEntries(members.map((m) => [m.user_id, m.full_name?.trim() || m.email]))}
                />
              </div>
            )}

            {tab === "health" && (
              <HealthSection
                locale={locale}
                recipientId={recipient.id}
                overview={healthOverview}
                doses={healthDoses}
                workspaceId={workspaceId ?? ""}
                viewerId={currentUserId}
                timezone={workspaceTimezone}
                isOwner={isOwner}
                isViewer={role === "viewer"}
                charts={chartIndex}
              />
            )}

            {tab === "timeline" && (
              <section aria-labelledby="timeline-heading" className="mt-4 space-y-3">
                <h2 id="timeline-heading" className="sr-only">
                  {t("detailTimelineHeading")}
                </h2>

                {isViewer && (
                  <p className="flex items-start gap-2 rounded-lg bg-[var(--color-info-soft)] px-4 py-3 text-base text-[var(--color-info-ink)]">
                    <Info size={20} aria-hidden="true" className="mt-0.5 shrink-0" />
                    <span>{t.rich("viewerBanner", { b: (chunks) => <strong className="font-semibold">{chunks}</strong> })}</span>
                  </p>
                )}

                {/* Caregivers and viewers read the owner's instructions here,
                    before logging (owners edit them on Profil). */}
                {!isOwner && (standingNote || dailyNote) && (
                  <aside
                    aria-label={t("instructionsLabel")}
                    data-testid="instruction-banner"
                    className="rounded-lg bg-[var(--color-lavender-soft)] px-4 py-3 text-base text-[var(--color-lavender-ink)]"
                  >
                    {standingNote && (
                      <>
                        <p className="flex items-center gap-2 font-semibold">
                          <Pin size={18} aria-hidden="true" className="shrink-0" />
                          {t("standingTitle")}
                        </p>
                        <p className="whitespace-pre-line wrap-anywhere">{standingNote}</p>
                      </>
                    )}
                    {dailyNote && (
                      <p className={`whitespace-pre-line wrap-anywhere ${standingNote ? "mt-2" : ""}`}>
                        <strong className="font-semibold">{t("dailyPrefix")}</strong> {dailyNote}
                      </p>
                    )}
                  </aside>
                )}

                {/* RPT-003 / OWN-009: date navigation. */}
                <DateNav
                  locale={locale}
                  recipientId={recipient.id}
                  date={viewDate}
                  today={today}
                  minDate={minDate}
                  category={activeCategory}
                  contributor={activeContributorId}
                />

                {!historyGated && activeCategory && (
                  <CategoryFilterChip
                    category={activeCategory}
                    label={tTimeline("categoryFilterActive", { category: activeCategoryLabel })}
                    clearHref={clearCategoryHref}
                    clearLabel={tTimeline("categoryFilterClear", { category: activeCategoryLabel })}
                  />
                )}

                {/* RPT-002: shown only when more than one person logged that day. */}
                {!historyGated && contributors.length > 0 && (
                  <ContributorChips
                    locale={locale}
                    recipientId={recipient.id}
                    contributors={contributors}
                    activeContributorId={activeContributorId}
                    date={viewDate}
                    category={activeCategory}
                  />
                )}

                {exportButton && (historyGated || timelineEmpty) && <div className="flex justify-end">{exportButton}</div>}

                {historyGated ? (
                  // The server refused this day: say why, not "nothing here".
                  <div
                    role="status"
                    data-testid="timeline-gated"
                    className="rounded-lg border-[1.5px] border-[var(--color-warning)] bg-[var(--color-warning-soft)] px-4 py-6 text-center text-[var(--color-warning-ink)]"
                  >
                    <Lock size={32} aria-hidden="true" className="mx-auto mb-2" />
                    <p className="text-base font-semibold">{tTimeline("gatedTitle")}</p>
                    <p className="mt-1 text-base">
                      {minDate
                        ? tTimeline("gatedBodySince", { since: formatDay(minDate, locale) })
                        : tTimeline("gatedBody")}
                    </p>
                    {isOwner && (
                      <Link href={`/${locale}/settings`} className="btn-base btn-secondary touch-target mt-4 w-full text-base">
                        {tTimeline("seePlans")}
                      </Link>
                    )}
                    <Link
                      href={`/${locale}/recipients/${id}`}
                      className="touch-target mt-1 inline-flex items-center justify-center px-2 text-base font-semibold text-[var(--color-accent)]"
                    >
                      {tTimeline("backToToday")}
                    </Link>
                  </div>
                ) : timelineEmpty ? (
                  <div role="status" data-testid="timeline-empty" className="card text-center">
                    {activeCategory || activeContributorId ? (
                      <>
                        <p className="text-base text-[var(--color-text)]">
                          {activeCategory
                            ? tTimeline("emptyForCategory", { category: activeCategoryLabel })
                            : tTimeline("emptyForContributor", { name: activeContributor?.name ?? "" })}
                        </p>
                        <Link
                          href={activeCategory ? clearCategoryHref : showAllHref}
                          className="touch-target mt-1 inline-flex items-center justify-center px-2 text-base font-semibold text-[var(--color-accent)]"
                        >
                          {tTimeline("showAll")}
                        </Link>
                      </>
                    ) : viewDate === today ? (
                      <>
                        <NotebookPen size={40} aria-hidden="true" className="mx-auto mb-2 text-[var(--color-text-muted)]" />
                        <p className="text-base font-semibold text-[var(--color-text)]">{tTimeline("emptyToday")}</p>
                        {canWrite && (
                          <p className="mt-1 text-base text-[var(--color-text-muted)]">
                            {tTimeline.rich("emptyTodayHint", { b: (chunks) => <strong className="font-semibold">{chunks}</strong> })}
                          </p>
                        )}
                        {workspaceId && canWrite && (
                          <DaySummaryTrigger
                            recipientId={recipient.id}
                            workspaceId={workspaceId ?? ""}
                            modules={recipient.enabled_modules}
                            label={tTimeline("summaryCta")}
                            recipientName={recipient.display_name?.trim() || recipient.full_name}
                            timezone={workspaceTimezone}
                          />
                        )}
                      </>
                    ) : (
                      <p className="text-base text-[var(--color-text)]">{tTimeline("emptyPast")}</p>
                    )}
                  </div>
                ) : (
                  <>
                    <div className="flex items-center justify-between gap-3">
                      <p className="text-base text-[var(--color-text-muted)]" data-testid="timeline-summary">
                        {summaryLine}
                      </p>
                      {exportButton}
                    </div>
                    <TimelineRail
                      entries={filteredEntries}
                      incidents={filteredIncidents}
                      shifts={filteredShifts}
                      timezone={workspaceTimezone}
                      viewerId={currentUserId}
                      tones={tones}
                      roles={roles}
                      isOwner={isOwner}
                      isToday={viewDate === today}
                      canWrite={canWrite}
                      workspaceId={workspaceId!}
                      recipientId={recipient.id}
                      recipientName={recipient.display_name?.trim() || recipient.full_name}
                      modules={recipient.enabled_modules}
                    />
                    {workspaceId && canWrite && viewDate === today && (
                      <DaySummaryTrigger
                        recipientId={recipient.id}
                        workspaceId={workspaceId ?? ""}
                        modules={recipient.enabled_modules}
                        label={tTimeline("forgotCta")}
                        recipientName={recipient.display_name?.trim() || recipient.full_name}
                        timezone={workspaceTimezone}
                      />
                    )}
                  </>
                )}
              </section>
            )}

            {/* Viewers get the normal bottom tab bar instead (§1). */}
            {workspaceId && canWrite && (
              <DetailActions
                recipientId={recipient.id}
                recipientName={recipient.display_name?.trim() || recipient.full_name}
                workspaceId={workspaceId ?? ""}
                modules={recipient.enabled_modules}
                ownerName={ownerToNotify(members, currentUserId)}
                alreadyLogged={
                  viewDate === today
                    ? alreadyLoggedByOthers(entries, currentUserId, locale, workspaceTimezone)
                    : {}
                }
              />
            )}
          </>
        ) : null}
      </main>
    </div>
  );
}

/** "27 Nov" for a YYYY-MM-DD day, in the app locale. */
function formatDay(day: string, locale: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "id-ID", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(y, m - 1, d)));
}
