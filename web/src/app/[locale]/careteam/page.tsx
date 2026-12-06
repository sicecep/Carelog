import Image from "next/image";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { CircleAlert } from "lucide-react";
import {
  APIError,
  assignmentApi,
  authApi,
  invitationApi,
  memberApi,
  pinResetApi,
  recipientApi,
  workspaceApi,
  type Invitation,
  type Member,
  type MeResponse,
  type PendingPINReset,
  type Recipient,
} from "@/lib/api-client";
import { CARE_TYPES, PLAN_LIMITS, type CareType, type Plan } from "@/lib/constants.generated";
import { dayInTimezone } from "@/lib/day";
import { recipientSubtitle } from "@/lib/recipient-details";
import { contributorTones, toneFor } from "@/lib/contributors";
import { DEFAULT_TIMEZONE } from "@/lib/format-time";
import { firstName } from "@/lib/today";
import { AppHeader } from "@/components/ui/AppHeader";
import { InviteCaregiver, type InviteRecipientOption } from "@/components/ui/InviteCaregiver";
import { PinResetApprovals } from "@/components/ui/PinResetApprovals";
import { TeamMembers, type TeamMemberData } from "@/components/ui/TeamMembers";
import { TeamInvitations, type TeamInvitationData } from "@/components/ui/TeamInvitations";
import { RetryButton } from "../recipients/[id]/retry-button";

interface CareTeamPageProps {
  params: Promise<{ locale: string }>;
}

// The empty-team illustration (640×640) at its card size on a 360px phone.
const ILLUSTRATION_PX = 160;
const isCareType = (v: string): v is CareType => (CARE_TYPES as readonly string[]).includes(v);
// Owner first, then caregivers, then Keluarga; joined order within a role.
const ROLE_ORDER: Record<Member["role"], number> = { owner: 0, caregiver: 1, viewer: 2 };

/**
 * Tim (docs/design/tim.md, variant A): PIN reset requests, the members with
 * who each caregiver looks after, and the pending invitations. Everything
 * but the member list is the owner's.
 */
export default async function CareTeamPage({ params }: CareTeamPageProps) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "tim" });
  const tPlans = await getTranslations({ locale, namespace: "settings.plans" });
  const tRecipients = await getTranslations({ locale, namespace: "recipients" });
  const tDetails = await getTranslations({ locale, namespace: "recipientDetails" });

  const forwarded = { Cookie: (await cookies()).toString() };

  let me: MeResponse | null = null;
  let redirectToLogin = false;
  try {
    me = (await authApi.me(undefined, forwarded)).data;
    if (!me) redirectToLogin = true;
  } catch (err) {
    if (!(err instanceof APIError && err.status === 401)) console.error("careteam page: /auth/me failed", err);
    redirectToLogin = true;
  }
  if (redirectToLogin || !me) redirect(`/${locale}/login`);

  const selfId = me.user.id;
  const workspace = me.workspaces.find((w) => w.active) ?? me.workspaces[0] ?? null;
  const role = (workspace?.role ?? "viewer") as Member["role"];
  const isOwner = role === "owner";

  let members: Member[] = [];
  let invites: Invitation[] = [];
  let pendingResets: PendingPINReset[] = [];
  let pendingResetsFailed = false;
  let timezone = DEFAULT_TIMEZONE;
  let plan: Plan = "free";
  let loadFailed = !workspace;
  let activeRecipients: Recipient[] = [];
  // user id → first names of the recipients they are assigned to.
  const caresFor = new Map<string, string[]>();

  if (workspace) {
    // PIN resets, invitations and the plan are owner-only reads; a failure
    // in any of them degrades that block instead of blanking the page.
    const [membersRes, invitesRes, resetsRes, wsRes, recipientsRes] = await Promise.all([
      memberApi.list(workspace.id, forwarded).catch((err) => {
        if (err instanceof APIError && err.status === 401) redirect(`/${locale}/login`);
        console.error("careteam page: members failed", err);
        return null;
      }),
      isOwner ? invitationApi.list(workspace.id, forwarded).catch(() => null) : null,
      isOwner
        ? pinResetApi.list(workspace.id, forwarded).catch(() => {
            pendingResetsFailed = true;
            return null;
          })
        : null,
      workspaceApi.get(workspace.id, forwarded).catch(() => null),
      recipientApi.list(workspace.id, forwarded).catch(() => null),
    ]);
    if (!membersRes) loadFailed = true;
    members = membersRes?.data ?? [];
    invites = invitesRes?.data ?? [];
    pendingResets = resetsRes?.data ?? [];
    if (wsRes?.data?.timezone) timezone = wsRes.data.timezone;
    const p = wsRes?.data?.plan;
    if (p && p in PLAN_LIMITS) plan = p as Plan;

    // "Merawat …" (tim.md §1): the members endpoint has no assignments, so
    // invert the per-recipient lists, in parallel. A non-owner sees only the
    // recipients they can open, so their view of others is the shared ones.
    const recipients = (recipientsRes?.data ?? []).filter((r) => r.is_active);
    activeRecipients = recipients;
    const assigned = await Promise.all(
      recipients.map((r) =>
        assignmentApi
          .list(workspace.id, r.id, forwarded)
          .then((res) => res.data ?? [])
          .catch(() => [])
      )
    );
    recipients.forEach((r, i) => {
      const name = firstName(r.display_name?.trim() || r.full_name) || r.full_name;
      for (const a of assigned[i]) caresFor.set(a.user_id, [...(caresFor.get(a.user_id) ?? []), name]);
    });
  }

  // Step 2 of the invite sheet: the active recipients as cards.
  const today = dayInTimezone(new Date(), timezone);
  const inviteOptions: InviteRecipientOption[] = activeRecipients.map((r) => ({
    id: r.id,
    name: r.display_name?.trim() || r.full_name,
    subtitle: recipientSubtitle(
      r,
      today,
      (c) => (isCareType(c) ? tRecipients(`careTypes.${c}`) : null),
      (age) => tDetails(age.unit === "months" ? "ageMonths" : "ageYears", { count: age.count })
    ),
    photoUrl: r.photo_url || undefined,
  }));

  const tones = contributorTones(members);
  // "5 Nov": day and month in the workspace zone, as on Terawat.
  const dayMonth = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "id-ID", {
    day: "numeric",
    month: "short",
    timeZone: timezone,
  });
  const joinedFmt = (iso: string) => dayMonth.format(new Date(iso));
  const rows: TeamMemberData[] = members
    .filter((m) => m.is_active)
    .sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || a.joined_at.localeCompare(b.joined_at))
    .map((m) => ({
      userId: m.user_id,
      name: m.full_name?.trim() || m.username || m.email,
      role: m.role,
      tone: toneFor(tones, m.user_id, m.role),
      isSelf: m.user_id === selfId,
      locked: m.pin_locked,
      joinedOn: joinedFmt(m.joined_at),
      username: m.username,
      caresFor: caresFor.get(m.user_id) ?? [],
    }));
  const inviteRows: TeamInvitationData[] = invites.map((i) => ({
    id: i.id,
    name: i.invitee_name,
    role: i.role,
    username: i.username,
    recipientIds: i.recipient_ids ?? [],
    expiresOn: joinedFmt(i.expires_at),
  }));

  const caregivers = rows.filter((m) => m.role === "caregiver").length;
  const maxCaregivers = PLAN_LIMITS[plan].maxCaregivers;
  const remaining = maxCaregivers === null ? null : Math.max(0, maxCaregivers - caregivers);
  const planName = tPlans(plan);
  const subtitle = !isOwner
    ? t("subtitleMember")
    : maxCaregivers === null
      ? t("subtitleUnlimited", { caregivers, plan: planName })
      : t("subtitle", { caregivers, max: maxCaregivers, plan: planName });
  // Owner alone, nobody invited yet (tim.md §3 "Owner only").
  const ownerAlone = isOwner && rows.every((m) => m.role === "owner") && inviteRows.length === 0;

  return (
    <div className="min-h-screen bg-[var(--color-bg)] pb-20 md:pb-0">
      <AppHeader locale={locale} />

      <main className="mx-auto max-w-5xl px-4 py-6 sm:px-6">
        <div className="mb-4 flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h1 className="font-heading text-[22px] font-bold text-[var(--color-text)]">{t("title")}</h1>
            {!loadFailed && (
              <p className="text-base text-[var(--color-text-muted)]" data-testid="team-subtitle">
                {subtitle}
              </p>
            )}
          </div>
          {isOwner && !loadFailed && workspace && (
            // At the plan limit the sheet opens on "Tim sudah penuh".
            <InviteCaregiver
              workspaceId={workspace.id}
              recipients={inviteOptions}
              remaining={remaining}
              maxCaregivers={maxCaregivers}
              planName={planName}
              trigger="pill"
              triggerLabel={t("invite")}
            />
          )}
        </div>

        {loadFailed || !workspace ? (
          <div role="alert" className="card space-y-4" data-testid="team-error">
            <p className="flex items-start gap-2 text-base text-[var(--color-error-ink)]">
              <CircleAlert size={22} aria-hidden="true" className="mt-0.5 shrink-0" />
              <span>
                <strong className="block font-semibold">{t("errorTitle")}</strong>
                {t("errorBody")}
              </span>
            </p>
            <RetryButton label={t("retry")} />
          </div>
        ) : (
          <>
            {/* First on the page: someone is waiting on these. */}
            {isOwner && (pendingResets.length > 0 || pendingResetsFailed) && (
              <PinResetApprovals
                workspaceId={workspace.id}
                initialItems={pendingResets}
                initialError={pendingResetsFailed}
                timezone={timezone}
              />
            )}

            <section aria-labelledby="members-heading">
              <h2 id="members-heading" className="mb-1 font-heading text-lg font-semibold text-[var(--color-text)]">
                {t("membersHeading", { count: rows.length })}
              </h2>
              <TeamMembers locale={locale} workspaceId={workspace.id} members={rows} canManage={isOwner} />
            </section>

            {ownerAlone && (
              <div className="card mt-4 flex flex-col items-center px-5 py-8 text-center" data-testid="team-empty">
                <Image
                  src="/assets/illustrations/empty-team.webp"
                  alt=""
                  width={ILLUSTRATION_PX}
                  height={ILLUSTRATION_PX}
                  className="mb-4 h-40 w-40"
                  priority
                />
                <h2 className="text-xl font-semibold text-[var(--color-text)]">{t("emptyTitle")}</h2>
                <p className="mt-2 mb-6 max-w-sm text-base text-[var(--color-text-muted)]">{t("emptyBody")}</p>
                <div className="w-full">
                  <InviteCaregiver
                    workspaceId={workspace.id}
                    recipients={inviteOptions}
                    remaining={remaining}
                    maxCaregivers={maxCaregivers}
                    planName={planName}
                    trigger="block"
                    triggerLabel={t("emptyCta")}
                  />
                </div>
              </div>
            )}

            {isOwner && <TeamInvitations workspaceId={workspace.id} invitations={inviteRows} />}
          </>
        )}
      </main>
    </div>
  );
}
