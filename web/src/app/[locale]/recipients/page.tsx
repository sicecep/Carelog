import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { CircleAlert, Plus } from "lucide-react";
import {
  APIError,
  assignmentApi,
  authApi,
  incidentApi,
  memberApi,
  recipientApi,
  workspaceApi,
  type AssignedCaregiver,
  type Incident,
  type Member,
  type MeResponse,
  type Recipient,
} from "@/lib/api-client";
import { CARE_TYPES, PLAN_LIMITS, type CareType, type Plan } from "@/lib/constants.generated";
import { AppHeader } from "@/components/ui/AppHeader";
import { EmptyRecipients } from "@/components/ui/EmptyRecipients";
import { dayInTimezone, shiftDay } from "@/lib/day";
import { DEFAULT_TIMEZONE, formatClock } from "@/lib/format-time";
import { recipientSubtitle } from "@/lib/recipient-details";
import { firstName, joinNames } from "@/lib/today";
import { RetryButton } from "./[id]/retry-button";
import { RecipientList, type ArchivedCardData, type RecipientCardData } from "./recipient-list";

interface RecipientsPageProps {
  params: Promise<{ locale: string }>;
}

// An unacknowledged incident from the last week counts as open, as on the
// owner Hari Ini.
const OPEN_INCIDENT_DAYS = 6;

const isCareType = (v: string): v is CareType => (CARE_TYPES as readonly string[]).includes(v);

/**
 * Terawat (docs/design/terawat.md, variant A): the workspace's recipients as
 * cards with today's status, the plan quota, and the archived profiles.
 */
export default async function RecipientsPage({ params }: RecipientsPageProps) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "terawat" });
  const tRecipients = await getTranslations({ locale, namespace: "recipients" });
  const tDetails = await getTranslations({ locale, namespace: "recipientDetails" });
  const tPlans = await getTranslations({ locale, namespace: "settings.plans" });

  // Server-side fetch with the Cookie header forwarded, same as the dashboard.
  const forwarded = { Cookie: (await cookies()).toString() };

  let me: MeResponse | null = null;
  let recipients: Recipient[] = [];
  let plan: Plan = "free";
  let timezone = DEFAULT_TIMEZONE;
  let members: Member[] = [];
  let redirectToLogin = false;
  let loadFailed = false;

  try {
    const res = await authApi.me(undefined, forwarded);
    me = res.data;
    if (!me) loadFailed = true;
  } catch (err) {
    if (err instanceof APIError && err.status === 401) {
      redirectToLogin = true;
    } else {
      console.error("recipients page: /auth/me failed", err);
      loadFailed = true;
    }
  }

  const workspace = me?.workspaces.find((w) => w.active) ?? me?.workspaces[0] ?? null;
  const viewerId = me?.user.id ?? "";

  if (workspace) {
    try {
      const [activeRes, archivedRes, wsRes, membersRes] = await Promise.all([
        recipientApi.list(workspace.id, forwarded),
        recipientApi.listArchived(workspace.id, forwarded),
        // Non-fatal: a plan lookup failure falls back to the free tier, which
        // only ever UNDER-promises capacity.
        workspaceApi.get(workspace.id, forwarded).catch(() => null),
        memberApi.list(workspace.id, forwarded).catch(() => null),
      ]);
      // Two independent queries can overlap if a row flips is_active between
      // the round-trips. Active wins.
      const byId = new Map<string, Recipient>();
      for (const r of archivedRes.data ?? []) byId.set(r.id, r);
      for (const r of activeRes.data ?? []) byId.set(r.id, r);
      recipients = [...byId.values()];

      const p = wsRes?.data?.plan;
      if (p && p in PLAN_LIMITS) plan = p as Plan;
      if (wsRes?.data?.timezone) timezone = wsRes.data.timezone;
      members = membersRes?.data ?? [];
    } catch (err) {
      if (err instanceof APIError && err.status === 401) {
        redirectToLogin = true;
      } else {
        console.error("recipients page: /recipients failed", err);
        loadFailed = true;
      }
    }
  }

  if (redirectToLogin) redirect(`/${locale}/login`);

  const role = (workspace?.role ?? "viewer") as "owner" | "caregiver" | "viewer";
  const isOwner = role === "owner";
  // Adding is a write: owners and caregivers may, viewers only read.
  const canAdd = role === "owner" || role === "caregiver";

  // The enforce_profile_limit trigger counts ACTIVE recipients only.
  const maxRecipients = PLAN_LIMITS[plan].maxRecipients;
  const active = recipients.filter((r) => r.is_active);
  const archived = recipients.filter((r) => !r.is_active);
  // Only the owner sees every active profile, so only their count can be
  // compared with the plan; a caregiver's add is checked by the API.
  const atLimit = isOwner && maxRecipients !== null && active.length >= maxRecipients;
  const today = dayInTimezone(new Date(), timezone);
  const nameOf = (r: Recipient) => r.display_name?.trim() || r.full_name;
  const subtitleOf = (r: Recipient) =>
    recipientSubtitle(
      r,
      today,
      (c) => (isCareType(c) ? tRecipients(`careTypes.${c}`) : null),
      (age) => tDetails(age.unit === "months" ? "ageMonths" : "ageYears", { count: age.count })
    );

  // Today's status per card (terawat.md §1 row 2): one timeline and one
  // assignment call per active recipient, in parallel; open incidents from
  // the owner's workspace log, or today's per recipient for everyone else.
  let cards: RecipientCardData[] = [];
  if (workspace && active.length > 0) {
    const roleOf = new Map(members.map((m) => [m.user_id, m.role]));
    const ownerIncidents: Incident[] | null = isOwner
      ? await incidentApi
          .list(workspace.id, { from: shiftDay(today, -OPEN_INCIDENT_DAYS), to: today }, forwarded)
          .then((res) => res.data ?? [])
          .catch(() => [])
      : null;
    cards = await Promise.all(
      active.map(async (r): Promise<RecipientCardData> => {
        const [entriesRes, assignedRes, incidentsRes] = await Promise.allSettled([
          recipientApi.getTimeline(workspace.id, r.id, today, forwarded),
          assignmentApi.list(workspace.id, r.id, forwarded),
          ownerIncidents ? Promise.resolve({ data: ownerIncidents }) : incidentApi.listForRecipient(workspace.id, r.id, today, forwarded),
        ]);
        const entries = entriesRes.status === "fulfilled" ? entriesRes.value.data ?? [] : [];
        const assigned: AssignedCaregiver[] = assignedRes.status === "fulfilled" ? assignedRes.value.data ?? [] : [];
        const open = (incidentsRes.status === "fulfilled" ? incidentsRes.value.data ?? [] : [])
          .filter((i) => i.recipient_id === r.id && !i.acknowledged_at)
          .sort((a, b) => b.severity_rank - a.severity_rank);

        const carers = assigned
          .filter((a) => a.user_id !== viewerId && roleOf.get(a.user_id) !== "viewer")
          .map((a) => firstName(a.full_name) || a.email);
        const last = entries.reduce((m, e) => (e.occurred_at > m ? e.occurred_at : m), "");
        return {
          id: r.id,
          name: nameOf(r),
          photoUrl: r.photo_url,
          subtitle: subtitleOf(r),
          carers: carers.length > 0 ? t("withCarers", { names: joinNames(carers, "&") }) : t("noCarers"),
          status:
            open.length > 0
              ? { kind: "incident", count: open.length, severity: open[0].severity }
              : entries.length > 0
                ? { kind: "entries", count: entries.length, last: formatClock(last, locale, timezone) }
                : { kind: "none" },
        };
      })
    );
  }

  const archivedFmt = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "id-ID", {
    day: "numeric",
    month: "short",
    timeZone: timezone,
  });
  const archivedCards: ArchivedCardData[] = archived.map((r) => ({
    id: r.id,
    name: nameOf(r),
    photoUrl: r.photo_url,
    subtitle: subtitleOf(r),
    archivedOn: archivedFmt.format(new Date(r.updated_at || r.created_at)),
  }));

  const planName = tPlans(plan);
  // The plan quota is the owner's business; a caregiver only sees the
  // profiles assigned to them, so their count would misread as the quota.
  const subtitle =
    role === "viewer"
      ? t("subtitleViewer")
      : role === "caregiver"
        ? t("subtitleCaregiver", { count: active.length })
        : maxRecipients === null
        ? t("subtitleUnlimited", { active: active.length, plan: planName })
        : t("subtitle", { active: active.length, max: maxRecipients, plan: planName });

  return (
    <div className="min-h-screen bg-[var(--color-bg)] pb-20 md:pb-0">
      <AppHeader locale={locale} />

      <main className="mx-auto max-w-5xl px-4 py-6 sm:px-6">
        <div className="mb-4 flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h1 className="font-heading text-[22px] font-bold text-[var(--color-text)]">{t("title")}</h1>
            {!loadFailed && (
              <p className="text-base text-[var(--color-text-muted)]" data-testid="terawat-subtitle">
                {subtitle}
              </p>
            )}
          </div>
          {canAdd && !loadFailed && (
            // 48px pill inside a 56px tap area. At the plan limit it turns
            // secondary but stays tappable: it points at the notice below.
            <Link
              href={atLimit ? "#plan-limit" : `/${locale}/onboarding?new=1`}
              aria-label={atLimit ? tRecipients("planLimitAria") : tRecipients("addRecipientAria")}
              data-testid="recipient-add"
              className="flex min-h-14 shrink-0 items-center"
            >
              <span
                className={
                  atLimit
                    ? "btn-base btn-secondary min-h-12! gap-1.5 px-4 text-base"
                    : "btn-base btn-primary min-h-12! gap-1.5 px-4 text-base"
                }
              >
                <Plus size={20} aria-hidden="true" />
                {t("add")}
              </span>
            </Link>
          )}
        </div>

        {canAdd && atLimit && !loadFailed && (
          <section
            id="plan-limit"
            aria-labelledby="plan-limit-heading"
            data-testid="plan-limit"
            className="mb-4 rounded-lg bg-[var(--color-lavender-soft)] px-4 py-3 text-base text-[var(--color-lavender-ink)]"
          >
            <h2 id="plan-limit-heading" className="font-semibold">
              {t("limitTitle", { plan: planName })}
            </h2>
            {/* Pro has no plan above it: archiving is the only way to add. */}
            <p>{plan === "pro" ? t("limitBodyPro", { max: maxRecipients ?? 0 }) : t("limitBody")}</p>
            {isOwner && (
              <Link
                href={`/${locale}/settings`}
                className="btn-base btn-secondary touch-target mt-3 w-full bg-[var(--color-surface)] text-base"
              >
                {t("seePlans")}
              </Link>
            )}
          </section>
        )}

        {loadFailed ? (
          <div role="alert" className="card space-y-4" data-testid="recipients-error">
            <p className="flex items-start gap-2 text-base text-[var(--color-error-ink)]">
              <CircleAlert size={22} aria-hidden="true" className="mt-0.5 shrink-0" />
              <span>
                <strong className="block font-semibold">{t("errorTitle")}</strong>
                {t("errorBody")}
              </span>
            </p>
            <RetryButton label={t("retry")} />
          </div>
        ) : active.length === 0 && archived.length === 0 ? (
          <EmptyRecipients locale={locale} canAdd={canAdd} />
        ) : (
          <RecipientList
            locale={locale}
            workspaceId={workspace?.id ?? ""}
            active={cards}
            archived={archivedCards}
            canManage={isOwner}
            atLimit={atLimit}
          />
        )}
      </main>
    </div>
  );
}
