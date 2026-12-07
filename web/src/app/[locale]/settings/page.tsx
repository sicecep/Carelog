import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import {
  APIError,
  authApi,
  memberApi,
  recipientApi,
  reminderApi,
  workspaceApi,
  type Member,
  type MeResponse,
  type ReminderPrefs,
  type Workspace,
} from "@/lib/api-client";
import { PLAN_LIMITS, type Plan } from "@/lib/constants.generated";
import { CONTRIBUTOR_INK, CONTRIBUTOR_SOFT, contributorTones, toneFor } from "@/lib/contributors";
import { AppHeader } from "@/components/ui/AppHeader";
import { AccountLists, type PlanUsage } from "@/components/ui/AccountLists";
import { APPEARANCE_COOKIE, parseAppearance } from "@/lib/appearance";

interface SettingsPageProps {
  params: Promise<{ locale: string }>;
}

// The "Akun" tab: the signed-in person's own account (who they are, password,
// sign out, caregiver reminders), then workspace settings for owners only —
// the API guards PATCH and DELETE on the workspace to owners.
export default async function SettingsPage({ params }: SettingsPageProps) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "workspaceSettings" });
  const tMe = await getTranslations({ locale, namespace: "account" });
  const tAkun = await getTranslations({ locale, namespace: "akun" });
  const tPlans = await getTranslations({ locale, namespace: "settings.plans" });

  // A server fetch has no cookie jar, so the incoming Cookie header is
  // forwarded explicitly. See authApi.me for the full reasoning.
  const forwarded = { Cookie: (await cookies()).toString() };

  let me: MeResponse | null = null;
  let workspace: Workspace | null = null;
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
      console.error("settings: /auth/me failed", err);
      loadFailed = true;
    }
  }

  const active = me?.workspaces.find((w) => w.active) ?? me?.workspaces[0] ?? null;
  let reminderPrefs: ReminderPrefs | null = null;
  // Workspace endpoints answer password_change_required until an admin-issued
  // temporary password is replaced; go straight to the change screen.
  const mustChangePassword = me?.auth?.password_change_required ?? false;
  // Owners sign in with a password (or should set one); caregivers use a
  // PIN, so the section only shows when it applies.
  const showPassword = Boolean(me?.auth?.has_password || active?.role === "owner");
  const isOwner = active?.role === "owner";

  if (active && !mustChangePassword) {
    try {
      const res = await workspaceApi.get(active.id, forwarded);
      workspace = res.data;
    } catch (err) {
      if (err instanceof APIError && err.status === 401) {
        redirectToLogin = true;
      } else {
        console.error("settings: /workspace failed", err);
        loadFailed = true;
      }
    }

    // NOT-001 (6): reminder prefs are meaningful only for caregivers —
    // owners receive the digest, never the reminder. Skip the fetch for
    // owners so the API is not asked for a value the UI will never render.
    if (active.role === "caregiver") {
      try {
        const res = await reminderApi.get(active.id, forwarded);
        reminderPrefs = res.data;
      } catch (err) {
        // Non-fatal: absent prefs = defaults (enabled, no snooze). The
        // API returns the same, so a fetch failure here just means the
        // caregiver sees the default state until the next reload.
        console.error("settings: /me/reminder-prefs failed", err);
        reminderPrefs = { disabled: false, snoozed_until: null };
      }
    }
  }

  // redirect() throws NEXT_REDIRECT, so it must run outside the try/catch that
  // would otherwise swallow it.
  if (redirectToLogin) redirect(`/${locale}/login`);
  if (mustChangePassword) redirect(`/${locale}/change-password`);

  const role = (active?.role ?? "viewer") as "owner" | "caregiver" | "viewer";

  // Profile card and plan usage: the members (contributor colour, username,
  // caregiver count) and, for owners, the active recipients. Non-fatal.
  let members: Member[] = [];
  let activeRecipients = 0;
  if (active && !loadFailed) {
    const [membersRes, recipientsRes] = await Promise.all([
      memberApi.list(active.id, forwarded).catch(() => null),
      isOwner ? recipientApi.list(active.id, forwarded).catch(() => null) : null,
    ]);
    members = membersRes?.data ?? [];
    activeRecipients = (recipientsRes?.data ?? []).filter((r) => r.is_active).length;
  }
  const self = members.find((m) => m.user_id === me?.user.id);
  const tone = toneFor(contributorTones(members), me?.user.id ?? "", role);
  const displayName = me?.user.full_name?.trim() || self?.username || me?.user.email || "";
  const identity = me?.user.email ? maskEmail(me.user.email) : self?.username ?? "";
  const plan = workspace && workspace.plan in PLAN_LIMITS ? (workspace.plan as Plan) : "free";
  const limits = PLAN_LIMITS[plan];
  const planUsage: PlanUsage | null =
    isOwner && workspace
      ? {
          planName: tPlans(plan),
          recipients: { used: activeRecipients, max: limits.maxRecipients },
          caregivers: { used: members.filter((m) => m.role === "caregiver").length, max: limits.maxCaregivers },
        }
      : null;
  const roleLabel = { owner: tAkun("roleOwner"), caregiver: tAkun("roleCaregiver"), viewer: tAkun("roleViewer") }[role];

  return (
    <div className="min-h-screen bg-[var(--color-bg)] pb-20 md:pb-0">
      <AppHeader locale={locale} />

      <main className="mx-auto max-w-xl px-4 py-6 sm:px-6">
        <h1 className="mb-4 font-heading text-[22px] font-bold text-[var(--color-text)]">{tMe("title")}</h1>

        {/* Outside the load-failed branch: signing out must work even when
            the workspace can't be loaded. */}
        <section
          className="flex items-center gap-3 rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)] p-3.5"
          aria-label={tMe("profileHeading")}
          data-testid="akun-profile"
        >
          <span
            aria-hidden="true"
            className={`flex h-14 w-14 shrink-0 items-center justify-center rounded-full font-heading text-[22px] font-bold ${CONTRIBUTOR_SOFT[tone]} ${CONTRIBUTOR_INK[tone]}`}
          >
            {displayName.charAt(0).toUpperCase()}
          </span>
          <div className="min-w-0 flex-1">
            <p className="font-heading text-lg font-semibold wrap-anywhere text-[var(--color-text)]">{displayName}</p>
            {active && (
              <p className="text-base wrap-anywhere text-[var(--color-text-muted)]">
                {tAkun("profileLine", { role: roleLabel, workspace: active.name })}
              </p>
            )}
            {identity && <p className="text-base wrap-anywhere text-[var(--color-text-muted)]">{identity}</p>}
          </div>
        </section>

        {loadFailed && (
          <p role="alert" className="mt-4 rounded-md bg-[var(--color-error-soft)] px-4 py-3 text-base text-[var(--color-error-ink)]">
            {t("errorGeneric")}
          </p>
        )}

        <AccountLists
          role={role}
          workspace={isOwner ? workspace : null}
          plan={planUsage}
          appearance={parseAppearance((await cookies()).get(APPEARANCE_COOKIE)?.value)}
          reminders={reminderPrefs && active ? { workspaceId: active.id, prefs: reminderPrefs } : null}
          password={showPassword ? (me?.auth?.has_password ? "change" : "set") : null}
          canChangePin={role === "caregiver"}
          isSuperAdmin={Boolean(me?.user.is_super_admin)}
        />
      </main>
    </div>
  );
}

// "r•••@contoh.id": enough to recognise the account, not to read it out.
function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!domain) return email;
  return `${local.charAt(0)}•••@${domain}`;
}
