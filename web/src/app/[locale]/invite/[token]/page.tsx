"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { useTranslations, useLocale } from "next-intl";
import { CircleAlert } from "lucide-react";
import { invitationApi, authApi, APIError, type InvitationPreview } from "@/lib/api-client";
import { PinPad } from "@/components/ui/PinPad";
import { hardNavigate } from "@/lib/hard-navigate";
import { joinNames } from "@/lib/today";
import { AuthBare, AuthCompact, AuthShell } from "@/components/ui/AuthShell";

type Step = "loading" | "invalid" | "phone" | "pin" | "confirm";

/**
 * Invite claim for phone-primary caregivers (AUTH-005).
 *
 * This replaces the old session-gated claim: a caregiver with no email could
 * never reach it, because claiming required a session and the only way to get
 * one was a magic link. The invite token itself is now the credential — the
 * owner vouched for this person by sending it over their own WhatsApp.
 *
 * Flow: preview the invite -> confirm phone -> choose PIN -> confirm PIN ->
 * account created, device enrolled, signed in. When the owner picked a
 * username (login revamp §5.2) the page shows it and the phone is optional.
 * When the owner typed a phone it is shown masked and not asked for again;
 * "Ganti nomor" lets the caregiver type another.
 */
export default function InviteClaimPage() {
  const t = useTranslations("invite");
  const tPin = useTranslations("pin");
  const tClaim = useTranslations("inviteClaim");
  const common = useTranslations("common");
  const locale = useLocale();
  const { token } = useParams<{ token: string }>();

  const [step, setStep] = useState<Step>("loading");
  const [workspaceName, setWorkspaceName] = useState("");
  const [username, setUsername] = useState("");
  const [inviter, setInviter] = useState("");
  const [recipients, setRecipients] = useState<NonNullable<InvitationPreview["recipients"]>>([]);
  const [phone, setPhone] = useState("");
  // The invite's phone, masked; "" when the owner did not type one.
  const [phoneHint, setPhoneHint] = useState("");
  const [changingPhone, setChangingPhone] = useState(false);
  // With a saved phone and no change, send none: the API uses the saved one.
  const usesInvitePhone = phoneHint !== "" && !changingPhone;
  const [firstPin, setFirstPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Preview the invite before asking for anything: a revoked or expired link
  // should say so immediately, not after the caregiver has typed a PIN.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await invitationApi.get(token);
        if (cancelled) return;
        setWorkspaceName(res.data?.workspace_name ?? "");
        setUsername(res.data?.username ?? "");
        setPhoneHint(res.data?.phone_hint ?? "");
        setInviter(res.data?.inviter_name ?? "");
        setRecipients(res.data?.recipients ?? []);
        setStep("phone");
      } catch {
        if (!cancelled) setStep("invalid");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [token]);

  function submitPhone(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const typed = phone.trim();
    // With a username on the invite the phone may be left empty; a changed
    // phone must be filled in.
    if (!usesInvitePhone && (typed !== "" || !username || changingPhone) && typed.length < 6) {
      setError(tPin("phoneInvalid"));
      return;
    }
    setError(null);
    setStep("pin");
  }

  // First PIN entry — hold it and ask again rather than enrolling straight
  // away. A mistyped PIN that nobody confirms locks the caregiver out of
  // their own account on the very first use.
  function choosePin(pin: string) {
    setFirstPin(pin);
    setError(null);
    setStep("confirm");
  }

  async function confirmPin(pin: string) {
    if (pin !== firstPin) {
      setError(tPin("mismatch"));
      setStep("pin");
      setFirstPin("");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await authApi.claimInviteWithPIN(token, usesInvitePhone ? "" : phone.trim(), pin, locale);
      // Full document navigation, NOT router.push — the claim response set
      // the session and device cookies, and server components must re-render
      // with them or the dashboard bounces back to /login.
      hardNavigate(`/${locale}/dashboard`);
    } catch (err) {
      const code = err instanceof APIError ? err.code : "";
      const message = err instanceof APIError ? err.message : "";
      if (code === "invitation_invalid") {
        setStep("invalid");
      } else if (code === "username_taken") {
        setError(t("usernameTaken"));
        setStep("phone");
        setFirstPin("");
      } else {
        // validation_error carries an actionable message (weak PIN, bad
        // phone) — show it rather than a generic failure.
        setError(message || t("errorClaiming"));
        setStep("pin");
        setFirstPin("");
      }
      setBusy(false);
    }
  }

  if (step === "loading") {
    return (
      <AuthShell appName={common("appName")}>
        <AuthCompact />
        <p role="status" className="text-center text-base text-[var(--color-text-muted)]">{t("loading")}</p>
      </AuthShell>
    );
  }

  if (step === "invalid") {
    return (
      <AuthShell appName={common("appName")}>
        <AuthCompact />
        <div role="alert" className="flex gap-2 rounded-md bg-[var(--color-error-soft)] px-4 py-4 text-[var(--color-error-ink)]">
          <CircleAlert size={22} aria-hidden="true" className="mt-0.5 shrink-0" />
          <div>
            <h1 className="text-lg font-semibold">{t("invalidTitle")}</h1>
            <p className="mt-1 text-base">{t("invalidBody")}</p>
          </div>
        </div>
      </AuthShell>
    );
  }

  const errorBanner = error && (
    <p role="alert" className="rounded-md bg-[var(--color-error-soft)] px-4 py-3 text-base text-[var(--color-error-ink)]">
      {error}
    </p>
  );

  if (step === "pin" || step === "confirm") {
    return (
      <AuthShell appName={common("appName")}>
        <AuthBare />
        <div className="flex flex-1 flex-col gap-5">
          <p className="text-base text-[var(--color-text-muted)]">{tClaim("stepOf", { n: 2 })}</p>
          <div className="text-center">
            <h1 className="font-heading text-[22px] font-bold text-[var(--color-text)]">
              {step === "pin" ? tPin("choosePin") : tPin("confirmPin")}
            </h1>
            <p className="mt-1 text-base text-[var(--color-text-muted)]">
              {step === "pin" ? tPin("choosePinHint") : tPin("confirmPinHint")}
            </p>
          </div>
          {/* A fresh pad per step, so the confirm entry starts empty. */}
          <PinPad key={step} onComplete={step === "pin" ? choosePin : confirmPin} disabled={busy} error={error} />
        </div>
      </AuthShell>
    );
  }

  const names = recipients.map((r) => r.name);
  const photo = recipients.find((r) => r.photo_url)?.photo_url;

  return (
    <AuthShell appName={common("appName")}>
      <AuthBare />
      <form onSubmit={submitPhone} className="flex flex-1 flex-col gap-5">
        <section className="rounded-xl bg-[var(--color-highlight-soft)] p-4" data-testid="invite-card">
          <p className="text-base text-[var(--color-text-muted)]">
            {inviter ? tClaim("invitedBy", { name: inviter }) : tClaim("invited")}
          </p>
          <h1 className="font-heading text-[22px] leading-snug font-bold wrap-anywhere text-[var(--color-text)]">
            {workspaceName ? tClaim("join", { workspace: workspaceName }) : t("title")}
          </h1>
          {names.length > 0 && (
            <div className="mt-3 flex items-center gap-3">
              {photo ? (
                // Owner-uploaded photo on the media host.
                // eslint-disable-next-line @next/next/no-img-element
                <img src={photo} alt="" className="h-14 w-14 shrink-0 rounded-lg object-cover" />
              ) : (
                <span
                  aria-hidden="true"
                  className="flex h-14 w-14 shrink-0 items-center justify-center rounded-lg bg-linear-to-br from-[var(--color-highlight-soft)] to-[var(--color-highlight)] font-heading text-xl font-bold text-[var(--color-highlight-ink)]"
                >
                  {names[0].charAt(0).toUpperCase()}
                </span>
              )}
              <p className="text-base text-[var(--color-text)]" data-testid="invite-cares-for">
                {tClaim("caresFor", { names: joinNames(names, tClaim("and")) })}
              </p>
            </div>
          )}
        </section>

        <p className="text-base text-[var(--color-text-muted)]">{tClaim("stepOf", { n: 1 })}</p>
        {errorBanner}

        {usesInvitePhone ? (
          <div>
            <p className="block text-base font-semibold text-[var(--color-text)]">{tClaim("phoneSavedLabel")}</p>
            <p
              className="mt-1 flex min-h-14 items-center rounded-[var(--radius-md)] bg-[var(--color-surface-hover)] px-4 font-heading text-lg font-semibold tracking-wide text-[var(--color-text)]"
              data-testid="invite-phone-hint"
            >
              {phoneHint}
            </p>
            <p className="mt-1 text-base text-[var(--color-text-muted)]">{tClaim("phoneSavedHint")}</p>
            <button
              type="button"
              onClick={() => {
                setChangingPhone(true);
                setPhone("");
                setError(null);
              }}
              data-testid="invite-phone-change"
              className="touch-target mt-1 inline-flex items-center text-left text-base font-semibold text-[var(--color-accent-ink)] underline underline-offset-4"
            >
              {tClaim("phoneChange")}
            </button>
            {username && <UsernameLine label={tClaim("usernameLine")} username={username} />}
          </div>
        ) : (
          <div>
            <label htmlFor="phone" className="block text-base font-semibold text-[var(--color-text)]">
              {phoneHint ? tClaim("phoneOwnLabel") : username ? t("phoneOptional") : tPin("phoneLabel")}
            </label>
            <input
              id="phone"
              name="phone"
              type="text"
              inputMode="tel"
              autoComplete="tel"
              required={!username || changingPhone}
              autoFocus={changingPhone}
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder={tPin("phonePlaceholder")}
              className="input-base mt-1 w-full text-base!"
            />
            {/* "The number your family used to invite you" is only true
                when they did not invite by username. */}
            <p className="mt-1 text-base text-[var(--color-text-muted)]">
              {phoneHint ? tClaim("phoneOwnHint") : username ? t("phoneIntroOptional") : tPin("phoneHint")}
            </p>
            {phoneHint && (
              <button
                type="button"
                onClick={() => {
                  setChangingPhone(false);
                  setPhone("");
                  setError(null);
                }}
                data-testid="invite-phone-use-invite"
                className="touch-target mt-1 inline-flex items-center text-left text-base font-semibold text-[var(--color-accent-ink)] underline underline-offset-4"
              >
                <span>
                  {tClaim.rich("phoneUseInvite", {
                    phone: phoneHint,
                    nowrap: (chunks) => <span className="whitespace-nowrap">{chunks}</span>,
                  })}
                </span>
              </button>
            )}
            {username && <UsernameLine label={tClaim("usernameLine")} username={username} />}
          </div>
        )}

        <button type="submit" className="btn-base btn-primary touch-target mt-auto w-full text-base">
          {tClaim("continueToPin")}
        </button>
      </form>
    </AuthShell>
  );
}

function UsernameLine({ label, username }: { label: string; username: string }) {
  return (
    <p className="mt-2 text-base text-[var(--color-text-muted)]" data-testid="invite-username">
      {label} <strong className="font-semibold text-[var(--color-text)]">{username}</strong>
    </p>
  );
}
