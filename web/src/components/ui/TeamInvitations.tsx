"use client";

// Pending invitations on Tim (docs/design/tim.md §1 row 4): a dashed card per
// invite and a "⋯" sheet with "Kirim ulang" and "Batalkan undangan".
//
// The API has no resend: "Kirim ulang" creates a fresh invitation with the
// same name, role, recipient and username, and only then revokes the old one,
// so a failure leaves the old code working. The phone is not stored with an
// invitation, so the sheet asks for it again (required when the invite has
// no username, since the API needs one of the two).

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Ellipsis, Loader2, RotateCw, X } from "lucide-react";
import { WhatsAppIcon } from "@/components/ui/WhatsAppIcon";
import { APIError, invitationApi, type Invitation } from "@/lib/api-client";
import { BottomSheet } from "@/components/ui/BottomSheet";

export interface TeamInvitationData {
  id: string;
  name: string;
  role: Invitation["role"];
  username?: string;
  recipientIds: string[];
  /** "9 Des", in the workspace zone. */
  expiresOn: string;
}

type Step = "menu" | "revoke" | "resend";

export function TeamInvitations({
  workspaceId,
  invitations,
}: {
  workspaceId: string;
  invitations: TeamInvitationData[];
}) {
  const t = useTranslations("tim");
  const [active, setActive] = useState<{ invite: TeamInvitationData; step: Step } | null>(null);

  if (invitations.length === 0) return null;

  return (
    <section aria-labelledby="invites-heading" className="mt-6" data-testid="team-invitations">
      <h2 id="invites-heading" className="mb-2 font-heading text-lg font-semibold text-[var(--color-text)]">
        {t("invitesHeading", { count: invitations.length })}
      </h2>
      <ul className="grid gap-2 md:grid-cols-2 md:gap-x-6">
        {invitations.map((inv) => (
          <li
            key={inv.id}
            data-testid={`team-invite-${inv.id}`}
            className="flex items-center gap-1 rounded-lg border-[1.5px] border-dashed border-[var(--color-border-control)] py-2.5 pr-1 pl-3.5"
          >
            <div className="min-w-0 flex-1">
              <p className="text-base font-semibold wrap-anywhere text-[var(--color-text)]">{inv.name}</p>
              <p className="text-base text-[var(--color-text-muted)]">
                {inv.role === "viewer" ? t("inviteRoleViewer") : t("inviteRoleCaregiver")} ·{" "}
                {t("expires", { date: inv.expiresOn })}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setActive({ invite: inv, step: "menu" })}
              aria-label={t("inviteMenuAria", { name: inv.name })}
              data-testid={`team-invite-menu-${inv.id}`}
              className="touch-target flex shrink-0 items-center justify-center rounded-full text-[var(--color-text-muted)] hover:bg-[var(--color-surface-hover)]"
            >
              <Ellipsis size={24} aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>

      {active?.step === "menu" && (
        <BottomSheet
          open
          onClose={() => setActive(null)}
          title={active.invite.name}
          subtitle={t("expires", { date: active.invite.expiresOn })}
          closeLabel={t("close")}
        >
          <ul className="pb-1" data-testid="team-invite-sheet">
            <li>
              <button
                type="button"
                onClick={() => setActive({ ...active, step: "resend" })}
                data-testid="team-invite-resend"
                className="flex min-h-14 w-full items-center gap-3 rounded-md px-2 text-left font-semibold text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]"
              >
                <RotateCw size={22} aria-hidden="true" />
                {t("resend")}
              </button>
            </li>
            <li>
              <button
                type="button"
                onClick={() => setActive({ ...active, step: "revoke" })}
                data-testid="team-invite-revoke"
                className="flex min-h-14 w-full items-center gap-3 rounded-md px-2 text-left font-semibold text-[var(--color-error-ink)] hover:bg-[var(--color-error-soft)]"
              >
                <X size={22} aria-hidden="true" />
                {t("revoke")}
              </button>
            </li>
          </ul>
        </BottomSheet>
      )}
      {active?.step === "revoke" && (
        <RevokeConfirm workspaceId={workspaceId} invite={active.invite} onClose={() => setActive(null)} />
      )}
      {active?.step === "resend" && (
        <ResendSheet workspaceId={workspaceId} invite={active.invite} onClose={() => setActive(null)} />
      )}
    </section>
  );
}

function errorText(err: unknown, fallback: string) {
  return err instanceof APIError && err.status < 500 ? err.message : fallback;
}

function RevokeConfirm({
  workspaceId,
  invite,
  onClose,
}: {
  workspaceId: string;
  invite: TeamInvitationData;
  onClose: () => void;
}) {
  const t = useTranslations("tim");
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const revoke = async () => {
    setBusy(true);
    setError(null);
    try {
      await invitationApi.revoke(workspaceId, invite.id);
      toast.success(t("revokedToast", { name: invite.name }));
      router.refresh();
      onClose();
    } catch (err) {
      setError(errorText(err, t("errorGeneric")));
      setBusy(false);
    }
  };

  return (
    <BottomSheet
      open
      onClose={() => !busy && onClose()}
      title={t("revokeTitle", { name: invite.name })}
      closeLabel={t("close")}
      footer={
        <div className="grid grid-cols-2 gap-3">
          <button type="button" autoFocus onClick={onClose} disabled={busy} className="btn-base btn-primary touch-target text-base">
            {t("cancel")}
          </button>
          <button
            type="button"
            onClick={() => void revoke()}
            disabled={busy}
            aria-busy={busy}
            data-testid="team-invite-revoke-confirm"
            className="btn-base btn-danger touch-target text-base"
          >
            {busy && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
            {t("revoke")}
          </button>
        </div>
      }
    >
      <p className="pb-1 text-base text-[var(--color-text-muted)]">{t("revokeBody")}</p>
      {error && (
        <p role="alert" className="mt-2 text-base text-[var(--color-error-ink)]">
          {error}
        </p>
      )}
    </BottomSheet>
  );
}

function ResendSheet({
  workspaceId,
  invite,
  onClose,
}: {
  workspaceId: string;
  invite: TeamInvitationData;
  onClose: () => void;
}) {
  const t = useTranslations("tim");
  const router = useRouter();
  const [phone, setPhone] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [whatsappUrl, setWhatsappUrl] = useState<string | null>(null);
  const needPhone = !invite.username;

  const close = () => {
    if (whatsappUrl) router.refresh();
    onClose();
  };

  const resend = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await invitationApi.create(workspaceId, {
        invitee_name: invite.name,
        role: invite.role,
        recipient_ids: invite.recipientIds,
        phone: phone.trim() || undefined,
        username: invite.username,
      });
      // The new code exists; retire the old one. A failed revoke only leaves
      // a second working code that expires on its own, so it is not fatal.
      await invitationApi.revoke(workspaceId, invite.id).catch(() => undefined);
      setWhatsappUrl(res.data?.whatsapp_url ?? null);
      if (!res.data?.whatsapp_url) close();
    } catch (err) {
      setError(err instanceof APIError && err.status < 500 ? err.message : t("resendFailed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <BottomSheet
      open
      onClose={() => !busy && close()}
      title={t("resendTitle")}
      subtitle={invite.name}
      closeLabel={t("close")}
      footer={
        whatsappUrl ? (
          <a
            href={whatsappUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={close}
            data-testid="team-invite-whatsapp"
            className="btn-base btn-primary touch-target w-full gap-2 text-base"
          >
            <WhatsAppIcon size={20} />
            {t("resendOpenWhatsApp")}
          </a>
        ) : (
          <button
            type="button"
            onClick={() => void resend()}
            disabled={busy || (needPhone && phone.trim() === "")}
            aria-busy={busy}
            data-testid="team-invite-resend-submit"
            className="btn-base btn-primary touch-target w-full text-base"
          >
            {busy && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
            {t("resendSubmit")}
          </button>
        )
      }
    >
      <div className="space-y-3 pb-1">
        {whatsappUrl ? (
          <p role="status" className="text-base text-[var(--color-text)]">
            {t("resendReady")}
          </p>
        ) : (
          <>
            <p className="text-base text-[var(--color-text-muted)]">{t("resendBody", { name: invite.name })}</p>
            <div>
              <label htmlFor="resend-phone" className="mb-1 block text-base font-semibold text-[var(--color-text)]">
                {needPhone ? t("resendPhoneLabel") : t("resendPhoneOptional")}
              </label>
              <input
                id="resend-phone"
                type="tel"
                inputMode="tel"
                autoComplete="off"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="0812…"
                data-testid="team-invite-phone"
                className="input-base w-full text-base!"
              />
              <p className="mt-1 text-base text-[var(--color-text-muted)]">
                {needPhone ? t("resendNeedPhone", { name: invite.name }) : t("resendPhoneHint", { name: invite.name })}
              </p>
            </div>
          </>
        )}
        {error && (
          <p role="alert" className="text-base text-[var(--color-error-ink)]">
            {error}
          </p>
        )}
      </div>
    </BottomSheet>
  );
}
