"use client";

// "Yang merawat {name} ({n})" on the Profil tab (docs/design/recipient-page.md
// §3, OWN-008A/B/C/D): the owner(s) plus everyone assigned to this
// recipient, with when they joined. The owner assigns caregivers from a
// sheet and revokes access after a confirm step.

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Check, Loader2, UserRoundMinus, UserRoundPlus } from "lucide-react";
import { cn } from "@/lib/utils";
import { APIError, assignmentApi, type AssignedCaregiver, type Member } from "@/lib/api-client";
import { CONTRIBUTOR_INK, CONTRIBUTOR_SOFT, contributorTones, toneFor } from "@/lib/contributors";
import { firstName } from "@/lib/today";
import { BottomSheet } from "./BottomSheet";

interface TeamRow {
  userId: string;
  name: string;
  role: string;
  since: string;
  /** Assigned (not an owner): the owner can revoke it. */
  revocable: boolean;
}

export function CareTeam({
  recipientId,
  recipientName,
  workspaceId,
  canManage,
  assigned,
  members,
  viewerId,
}: {
  recipientId: string;
  recipientName: string;
  workspaceId: string;
  /** Owner: assign and revoke. */
  canManage: boolean;
  assigned: AssignedCaregiver[];
  members: Member[];
  viewerId: string;
}) {
  const t = useTranslations("careTeam");
  const locale = useLocale();
  const tones = contributorTones(members);
  const roleOf = new Map(members.map((m) => [m.user_id, m.role]));
  const [assigning, setAssigning] = useState(false);
  const [revoking, setRevoking] = useState<TeamRow | null>(null);

  const rows: TeamRow[] = [
    ...members
      .filter((m) => m.role === "owner" && m.is_active)
      .map((m) => ({
        userId: m.user_id,
        name: m.full_name?.trim() || m.email,
        role: "owner",
        since: m.joined_at,
        revocable: false,
      })),
    ...assigned
      .filter((a) => roleOf.get(a.user_id) !== "owner")
      .map((a) => ({
        userId: a.user_id,
        name: a.full_name?.trim() || a.email,
        role: roleOf.get(a.user_id) ?? "caregiver",
        since: a.assigned_at,
        revocable: true,
      })),
  ];

  const assignedIds = new Set(assigned.map((a) => a.user_id));
  const candidates = members.filter((m) => m.role === "caregiver" && m.is_active && !assignedIds.has(m.user_id));
  const sinceFmt = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "id-ID", { day: "numeric", month: "short" });

  return (
    <section aria-labelledby="care-team-heading">
      <h2 id="care-team-heading" className="mb-1 text-lg font-semibold text-[var(--color-text)]">
        {t("heading", { name: recipientName, count: rows.length })}
      </h2>
      <ul data-testid="care-team">
        {rows.map((row) => {
          const tone = toneFor(tones, row.userId, row.role);
          const you = row.userId === viewerId;
          return (
            <li
              key={row.userId}
              className="flex items-center gap-3 border-b border-[var(--color-border)] py-2 last:border-b-0"
            >
              <span
                aria-hidden="true"
                className={cn(
                  "flex h-12 w-12 shrink-0 items-center justify-center rounded-full font-semibold",
                  CONTRIBUTOR_SOFT[tone],
                  CONTRIBUTOR_INK[tone]
                )}
              >
                {row.name.trim().charAt(0).toUpperCase()}
              </span>
              <div className="min-w-0 flex-1">
                <p className="font-semibold wrap-anywhere text-[var(--color-text)]">
                  {you ? t("you", { name: row.name }) : row.name}
                </p>
                <p className="text-base text-[var(--color-text-muted)]">
                  {t("roleSince", { role: t(`roles.${row.role}`), since: sinceFmt.format(new Date(row.since)) })}
                </p>
              </div>
              {canManage && row.revocable && (
                <button
                  type="button"
                  onClick={() => setRevoking(row)}
                  aria-label={t("revokeAria", { name: row.name, recipient: recipientName })}
                  data-testid={`revoke-${row.userId}`}
                  className="touch-target flex shrink-0 items-center justify-center rounded-full text-[var(--color-error-ink)] hover:bg-[var(--color-error-soft)]"
                >
                  <UserRoundMinus size={22} aria-hidden="true" />
                </button>
              )}
            </li>
          );
        })}
      </ul>

      {canManage && (
        <button
          type="button"
          onClick={() => setAssigning(true)}
          data-testid="assign-open"
          className="btn-base btn-secondary touch-target mt-3 w-full text-base"
        >
          <UserRoundPlus size={20} aria-hidden="true" />
          {t("assign")}
        </button>
      )}

      {assigning && (
        <AssignSheet
          recipientId={recipientId}
          recipientName={recipientName}
          workspaceId={workspaceId}
          candidates={candidates}
          tones={tones}
          onClose={() => setAssigning(false)}
        />
      )}
      {revoking && (
        <RevokeSheet
          row={revoking}
          recipientId={recipientId}
          recipientName={recipientName}
          workspaceId={workspaceId}
          onClose={() => setRevoking(null)}
        />
      )}
    </section>
  );
}

function AssignSheet({
  recipientId,
  recipientName,
  workspaceId,
  candidates,
  tones,
  onClose,
}: {
  recipientId: string;
  recipientName: string;
  workspaceId: string;
  candidates: Member[];
  tones: ReturnType<typeof contributorTones>;
  onClose: () => void;
}) {
  const t = useTranslations("careTeam");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const router = useRouter();
  const [picked, setPicked] = useState<Member | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameOf = (m: Member) => m.full_name?.trim() || m.email;

  const assign = async () => {
    if (!picked) return;
    setSaving(true);
    setError(null);
    try {
      await assignmentApi.assign(workspaceId, recipientId, picked.user_id);
      toast.success(t("assignedToast", { name: firstName(nameOf(picked)), recipient: recipientName }));
      router.refresh();
      onClose();
    } catch (err) {
      setError(err instanceof APIError ? err.message : t("errorGeneric"));
      setSaving(false);
    }
  };

  return (
    <BottomSheet
      open
      onClose={onClose}
      title={t("assign")}
      subtitle={t("forRecipient", { name: recipientName })}
      closeLabel={tCommon("close")}
      footer={
        candidates.length > 0 ? (
          <button
            type="button"
            onClick={() => void assign()}
            disabled={!picked || saving}
            aria-busy={saving}
            data-testid="assign-confirm"
            className="btn-base btn-primary touch-target w-full text-base disabled:opacity-50"
          >
            {saving && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
            {picked ? t("assignName", { name: firstName(nameOf(picked)) }) : t("assign")}
          </button>
        ) : undefined
      }
    >
      {candidates.length === 0 ? (
        <p className="pb-2 text-base text-[var(--color-text-muted)]">
          {t.rich("noCandidates", {
            link: (chunks) => (
              <Link href={`/${locale}/careteam`} className="font-semibold text-[var(--color-accent)] underline">
                {chunks}
              </Link>
            ),
          })}
        </p>
      ) : (
        <ul role="radiogroup" aria-label={t("assign")} className="space-y-1 pb-1">
          {candidates.map((m) => {
            const on = picked?.user_id === m.user_id;
            const tone = toneFor(tones, m.user_id, m.role);
            return (
              <li key={m.user_id}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => setPicked(m)}
                  data-testid={`assign-candidate-${m.user_id}`}
                  className={cn(
                    "flex min-h-18 w-full items-center gap-3 rounded-md px-3 py-2 text-left",
                    on ? "bg-[var(--color-accent-soft)]" : "hover:bg-[var(--color-surface-hover)]"
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      "flex h-12 w-12 shrink-0 items-center justify-center rounded-full font-semibold",
                      CONTRIBUTOR_SOFT[tone],
                      CONTRIBUTOR_INK[tone]
                    )}
                  >
                    {nameOf(m).charAt(0).toUpperCase()}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold wrap-anywhere text-[var(--color-text)]">{nameOf(m)}</span>
                    <span className="block text-base text-[var(--color-text-muted)]">{t("roles.caregiver")}</span>
                  </span>
                  {on && <Check size={22} aria-hidden="true" className="shrink-0 text-[var(--color-accent)]" />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {error && (
        <p role="alert" className="mt-2 text-base text-[var(--color-error-ink)]">
          {error}
        </p>
      )}
    </BottomSheet>
  );
}

// The confirm step for "Cabut akses" (DESIGN.md §8.6: cancel gets the focus,
// the danger button sits on the right).
function RevokeSheet({
  row,
  recipientId,
  recipientName,
  workspaceId,
  onClose,
}: {
  row: TeamRow;
  recipientId: string;
  recipientName: string;
  workspaceId: string;
  onClose: () => void;
}) {
  const t = useTranslations("careTeam");
  const tCommon = useTranslations("common");
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const first = firstName(row.name) || row.name;

  const revoke = async () => {
    setSaving(true);
    setError(null);
    try {
      await assignmentApi.revoke(workspaceId, recipientId, row.userId);
      toast.success(t("revokedToast", { name: first, recipient: recipientName }));
      router.refresh();
      onClose();
    } catch (err) {
      setError(err instanceof APIError ? err.message : t("errorGeneric"));
      setSaving(false);
    }
  };

  return (
    <BottomSheet
      open
      onClose={onClose}
      title={t("revokeTitle", { name: first, recipient: recipientName })}
      closeLabel={tCommon("close")}
      footer={
        <div className="grid grid-cols-2 gap-3">
          <button
            type="button"
            autoFocus
            onClick={onClose}
            disabled={saving}
            className="btn-base btn-secondary touch-target text-base"
          >
            {tCommon("cancel")}
          </button>
          <button
            type="button"
            onClick={() => void revoke()}
            disabled={saving}
            aria-busy={saving}
            data-testid="revoke-confirm"
            className="btn-base btn-danger touch-target text-base"
          >
            {saving && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
            {t("revoke")}
          </button>
        </div>
      }
    >
      <p className="pb-1 text-base text-[var(--color-text-muted)]">
        {t("revokeBody", { name: first, recipient: recipientName })}
      </p>
      {error && (
        <p role="alert" className="mt-2 text-base text-[var(--color-error-ink)]">
          {error}
        </p>
      )}
    </BottomSheet>
  );
}
