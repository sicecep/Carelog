"use client";

// Tim members (docs/design/tim.md §1 row 3, §2): one row per member with the
// contributor-colour avatar and role tag. For the owner each row opens the
// member sheet (unlock, role, username, who they care for, remove with a
// confirm step); everyone else gets the same rows read-only.

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Check, ChevronRight, Loader2, Lock } from "lucide-react";
import { cn } from "@/lib/utils";
import { APIError, memberApi, type Member } from "@/lib/api-client";
import { CONTRIBUTOR_INK, CONTRIBUTOR_SOFT, type ContributorTone } from "@/lib/contributors";
import { joinNames } from "@/lib/today";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { CHIP, CHIP_ON } from "@/components/ui/sheet-fields";

export interface TeamMemberData {
  userId: string;
  name: string;
  role: Member["role"];
  tone: ContributorTone;
  isSelf: boolean;
  locked: boolean;
  /** "5 Nov", in the workspace zone. */
  joinedOn: string;
  username?: string;
  /** First names of the recipients this caregiver is assigned to. */
  caresFor: string[];
}

const ROLE_KEY = { owner: "roleOwner", caregiver: "roleCaregiver", viewer: "roleViewer" } as const;
// The roles an owner can give another member from the sheet (tim.md §2.2).
const ASSIGNABLE: Member["role"][] = ["caregiver", "viewer"];

function useRoleLabel() {
  const t = useTranslations("careteam");
  return (role: Member["role"]) => t(ROLE_KEY[role]);
}

function Avatar({ member, className }: { member: TeamMemberData; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex h-12 w-12 shrink-0 items-center justify-center rounded-full font-heading text-lg font-bold",
        CONTRIBUTOR_SOFT[member.tone],
        CONTRIBUTOR_INK[member.tone],
        className
      )}
    >
      {member.name.trim().charAt(0).toUpperCase()}
    </span>
  );
}

function RoleTag({ member }: { member: TeamMemberData }) {
  const roleLabel = useRoleLabel();
  return (
    <span
      className={cn(
        "inline-flex rounded-sm px-2 text-base font-semibold",
        CONTRIBUTOR_SOFT[member.tone],
        CONTRIBUTOR_INK[member.tone]
      )}
    >
      {roleLabel(member.role)}
    </span>
  );
}

export function TeamMembers({
  locale,
  workspaceId,
  members: initial,
  canManage,
}: {
  locale: string;
  workspaceId: string;
  members: TeamMemberData[];
  /** Owner: rows open the member sheet; lock tags show. */
  canManage: boolean;
}) {
  const t = useTranslations("tim");
  const tCare = useTranslations("careteam");
  const [members, setMembers] = useState(initial);
  const [openId, setOpenId] = useState<string | null>(null);
  const open = members.find((m) => m.userId === openId) ?? null;

  const line = (m: TeamMemberData) => {
    if (m.role === "owner") return t("allRecipients");
    if (m.role === "viewer") return t("viewerLine");
    const cares = m.caresFor.length > 0 ? t("caresFor", { names: joinNames(m.caresFor, t("and")) }) : t("caresForNone");
    return `${cares} · ${t("joined", { date: m.joinedOn })}`;
  };

  const update = (userId: string, patch: Partial<TeamMemberData>) =>
    setMembers((prev) => prev.map((m) => (m.userId === userId ? { ...m, ...patch } : m)));

  return (
    <>
      <ul className="grid md:grid-cols-2 md:gap-x-6" data-testid="team-members">
        {members.map((m) => {
          const body = (
            <>
              <Avatar member={m} />
              <span className="min-w-0 flex-1">
                <span className="block text-base font-semibold wrap-anywhere text-[var(--color-text)]">
                  {m.name}
                  {m.isSelf && ` ${t("you")}`}
                </span>
                <span className="flex flex-wrap gap-1">
                  <RoleTag member={m} />
                  {canManage && m.locked && (
                    <span className="inline-flex items-center gap-1 rounded-sm bg-[var(--color-error-soft)] px-2 text-base font-semibold text-[var(--color-error-ink)]">
                      <Lock size={14} aria-hidden="true" />
                      {tCare("locked")}
                    </span>
                  )}
                </span>
                <span className="block text-base wrap-anywhere text-[var(--color-text-muted)]">{line(m)}</span>
              </span>
            </>
          );
          return (
            <li key={m.userId} className="border-b border-[var(--color-border)]" data-testid={`team-member-${m.userId}`}>
              {canManage ? (
                <button
                  type="button"
                  onClick={() => setOpenId(m.userId)}
                  aria-label={t("openMemberAria", { name: m.name })}
                  className="flex min-h-16 w-full items-center gap-3 py-2.5 text-left hover:bg-[var(--color-surface-hover)]"
                >
                  {body}
                  <ChevronRight size={22} aria-hidden="true" className="shrink-0 text-[var(--color-text-muted)]" />
                </button>
              ) : (
                <div className="flex min-h-16 items-center gap-3 py-2.5">{body}</div>
              )}
            </li>
          );
        })}
      </ul>

      {open && (
        <MemberSheet
          key={open.userId}
          locale={locale}
          workspaceId={workspaceId}
          member={open}
          onChange={(patch) => update(open.userId, patch)}
          onRemoved={() => {
            setMembers((prev) => prev.filter((m) => m.userId !== open.userId));
            setOpenId(null);
          }}
          onClose={() => setOpenId(null)}
        />
      )}
    </>
  );
}

function errorText(err: unknown, fallback: string) {
  // The API's guard messages (last owner, self-demotion) are written for the
  // end user; anything else gets the generic line.
  return err instanceof APIError && err.status < 500 ? err.message : fallback;
}

function MemberSheet({
  locale,
  workspaceId,
  member,
  onChange,
  onRemoved,
  onClose,
}: {
  locale: string;
  workspaceId: string;
  member: TeamMemberData;
  onChange: (patch: Partial<TeamMemberData>) => void;
  onRemoved: () => void;
  onClose: () => void;
}) {
  const t = useTranslations("tim");
  const tCare = useTranslations("careteam");
  const roleLabel = useRoleLabel();
  const router = useRouter();
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<"unlock" | "role" | "username" | "remove" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(member.username ?? "");
  const [usernameError, setUsernameError] = useState<string | null>(null);

  // The owner's own account (and any co-owner) is read-only here: the API
  // refuses self-demotion and removing the last owner.
  const readOnly = member.isSelf;
  const canChangeRole = !readOnly && member.role !== "owner";

  const unlock = async () => {
    setBusy("unlock");
    setError(null);
    try {
      await memberApi.unlockPIN(workspaceId, member.userId);
      onChange({ locked: false });
      toast.success(tCare("unlocked", { name: member.name }));
    } catch (err) {
      setError(errorText(err, t("errorGeneric")));
    } finally {
      setBusy(null);
    }
  };

  const changeRole = async (role: Member["role"]) => {
    if (role === member.role) return;
    const previous = member.role;
    onChange({ role });
    setBusy("role");
    setError(null);
    try {
      await memberApi.updateRole(workspaceId, member.userId, role);
      toast.success(t("roleSaved", { name: member.name, role: roleLabel(role) }));
      router.refresh();
    } catch (err) {
      onChange({ role: previous });
      setError(errorText(err, t("errorGeneric")));
    } finally {
      setBusy(null);
    }
  };

  const saveUsername = async () => {
    setBusy("username");
    setUsernameError(null);
    try {
      const res = await memberApi.updateUsername(workspaceId, member.userId, draft.trim());
      onChange({ username: res.data?.username ?? draft.trim().toLowerCase() });
      setEditing(false);
      toast.success(tCare("usernameSaved"));
    } catch (err) {
      const code = err instanceof APIError ? err.code : "";
      setUsernameError(
        code === "username_taken"
          ? tCare("usernameTaken")
          : code === "username_invalid"
            ? tCare("usernameInvalid")
            : t("errorGeneric")
      );
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    setBusy("remove");
    setError(null);
    try {
      await memberApi.remove(workspaceId, member.userId);
      toast.success(t("removedToast", { name: member.name }));
      router.refresh();
      onRemoved();
    } catch (err) {
      setError(errorText(err, t("errorGeneric")));
      setBusy(null);
    }
  };

  if (confirming) {
    // DESIGN.md §8.6 alert dialog, as a sheet: "Batal" focused first.
    return (
      <BottomSheet
        open
        onClose={() => busy !== "remove" && setConfirming(false)}
        title={t("removeTitle", { name: member.name })}
        closeLabel={t("close")}
        footer={
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              autoFocus
              onClick={() => setConfirming(false)}
              disabled={busy === "remove"}
              className="btn-base btn-primary touch-target text-base"
            >
              {t("cancel")}
            </button>
            <button
              type="button"
              onClick={() => void remove()}
              disabled={busy === "remove"}
              aria-busy={busy === "remove"}
              data-testid="member-remove-confirm"
              className="btn-base btn-danger touch-target text-base"
            >
              {busy === "remove" && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
              {t("remove")}
            </button>
          </div>
        }
      >
        <p className="pb-1 text-base text-[var(--color-text-muted)]">{t("removeBody", { name: member.name })}</p>
        {error && (
          <p role="alert" className="mt-2 text-base text-[var(--color-error-ink)]">
            {error}
          </p>
        )}
      </BottomSheet>
    );
  }

  return (
    <BottomSheet
      open
      onClose={onClose}
      title={member.name}
      subtitle={t("sheetSubtitle", { role: roleLabel(member.role), date: member.joinedOn })}
      leading={<Avatar member={member} />}
      closeLabel={t("close")}
    >
      <div className="space-y-5 pb-1" data-testid="member-sheet">
        {member.locked && (
          <div className="flex items-center gap-3 rounded-md bg-[var(--color-error-soft)] py-1 pr-1 pl-3 text-base text-[var(--color-error-ink)]">
            <Lock size={22} aria-hidden="true" className="shrink-0" />
            <span className="flex-1">{t("lockedBanner")}</span>
            <button
              type="button"
              onClick={() => void unlock()}
              disabled={busy === "unlock"}
              data-testid="member-unlock"
              className="touch-target shrink-0 rounded-md px-3 font-semibold hover:bg-[var(--color-surface)]"
            >
              {busy === "unlock" ? <Loader2 size={20} aria-hidden="true" className="animate-spin" /> : tCare("unlock")}
            </button>
          </div>
        )}

        {readOnly && <p className="text-base text-[var(--color-text-muted)]">{t("ownerReadOnly")}</p>}

        {canChangeRole && (
          <fieldset>
            <legend className="mb-2 text-base font-semibold text-[var(--color-text)]">{t("roleLabel")}</legend>
            <div className="grid grid-cols-2 gap-3">
              {ASSIGNABLE.map((role) => {
                const on = member.role === role;
                return (
                  <button
                    key={role}
                    type="button"
                    aria-pressed={on}
                    disabled={busy === "role"}
                    onClick={() => void changeRole(role)}
                    data-testid={`member-role-${role}`}
                    className={cn(CHIP, on && CHIP_ON)}
                  >
                    {on && <Check size={18} aria-hidden="true" />}
                    {roleLabel(role)}
                  </button>
                );
              })}
            </div>
            <p className="mt-2 text-base text-[var(--color-text-muted)]">{t("viewerHint")}</p>
          </fieldset>
        )}

        {member.role !== "viewer" && (
          <div>
            <p className="text-base font-semibold text-[var(--color-text)]">{t("usernameLabel")}</p>
            {editing ? (
              <div className="mt-2 space-y-2">
                <input
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  aria-label={tCare("usernameFor", { name: member.name })}
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  data-testid="member-username-input"
                  className="input-base w-full text-base!"
                />
                <p className="text-base text-[var(--color-text-muted)]">{tCare("usernameHelp")}</p>
                {usernameError && (
                  <p role="alert" className="text-base text-[var(--color-error-ink)]">
                    {usernameError}
                  </p>
                )}
                <div className="grid grid-cols-2 gap-3">
                  <button
                    type="button"
                    onClick={() => {
                      setEditing(false);
                      setDraft(member.username ?? "");
                      setUsernameError(null);
                    }}
                    className="btn-base btn-secondary touch-target text-base"
                  >
                    {t("cancel")}
                  </button>
                  <button
                    type="button"
                    onClick={() => void saveUsername()}
                    disabled={busy === "username" || draft.trim() === ""}
                    data-testid="member-username-save"
                    className="btn-base btn-primary touch-target text-base"
                  >
                    {busy === "username" && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
                    {t("save")}
                  </button>
                </div>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                <span
                  className={cn(
                    "min-w-0 flex-1 text-base wrap-anywhere",
                    member.username ? "font-mono text-[var(--color-text)]" : "text-[var(--color-text-muted)]"
                  )}
                  data-testid="member-username"
                >
                  {member.username || t("usernameNone")}
                </span>
                {!readOnly && (
                  <button
                    type="button"
                    onClick={() => setEditing(true)}
                    data-testid="member-username-edit"
                    className="touch-target shrink-0 rounded-md px-3 font-semibold text-[var(--color-accent)] hover:bg-[var(--color-surface-hover)]"
                  >
                    {member.username ? t("change") : t("set")}
                  </button>
                )}
              </div>
            )}
          </div>
        )}

        {member.role === "caregiver" && (
          <div>
            <p className="text-base font-semibold text-[var(--color-text)]">{t("caresForLabel")}</p>
            <p className="text-base text-[var(--color-text)]" data-testid="member-cares-for">
              {member.caresFor.length > 0 ? member.caresFor.join(", ") : t("caresForNone")}
            </p>
            <Link
              href={`/${locale}/recipients`}
              className="touch-target inline-flex items-center font-semibold text-[var(--color-accent)]"
            >
              {t("manageAssignments")}
            </Link>
          </div>
        )}

        {error && (
          <p role="alert" className="text-base text-[var(--color-error-ink)]">
            {error}
          </p>
        )}

        {!readOnly && (
          <button
            type="button"
            onClick={() => {
              setError(null);
              setConfirming(true);
            }}
            data-testid="member-remove"
            className="btn-base touch-target w-full border-[1.5px]! border-[var(--color-error)]! bg-[var(--color-surface)] text-base text-[var(--color-error-ink)] hover:bg-[var(--color-error-soft)]"
          >
            {t("removeButton")}
          </button>
        )}
      </div>
    </BottomSheet>
  );
}
