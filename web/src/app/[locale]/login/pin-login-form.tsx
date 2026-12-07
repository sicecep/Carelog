"use client";

import { useState } from "react";
import { useTranslations, useLocale } from "next-intl";
import { Lock, UserRound } from "lucide-react";
import { authApi, APIError } from "@/lib/api-client";
import { AuthBare, AuthCompact } from "@/components/ui/AuthShell";
import { PinPad } from "@/components/ui/PinPad";
import { hardNavigate } from "@/lib/hard-navigate";

type Step = "identifier" | "pin" | "forgot-sent";

// A phone number is shown as "0812 •••• 7890" on the PIN step; a username as typed.
const MIN_PHONE_DIGITS = 8;
const SHOWN_DIGITS = 4;
function maskIdentifier(identifier: string): string {
  const digits = identifier.replace(/\D/g, "");
  if (digits.length < MIN_PHONE_DIGITS || /[a-z]/i.test(identifier)) return identifier;
  return `${digits.slice(0, SHOWN_DIGITS)} •••• ${digits.slice(-SHOWN_DIGITS)}`;
}

/**
 * Caregiver sign-in: phone number or username, then PIN (AUTH-005, login
 * revamp D3). Works from any device (D4); a device not seen before is
 * remembered by the API and the owner is told.
 *
 * Two steps rather than one screen because the PIN pad needs the full
 * viewport on a small phone, and because the identifier is usually
 * remembered by the browser while the PIN never is.
 */
export function PinLoginForm({ title }: { title: string }) {
  const t = useTranslations("pin");
  const tSignin = useTranslations("signin");
  const locale = useLocale();

  const [step, setStep] = useState<Step>("identifier");
  const [identifier, setIdentifier] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [locked, setLocked] = useState(false);
  const [busy, setBusy] = useState(false);

  function submitIdentifier(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    // Shortest valid username is 3 characters; the API decides the rest.
    if (identifier.trim().length < 3) {
      setError(t("identifierInvalid"));
      return;
    }
    setError(null);
    setStep("pin");
  }

  async function submitPin(pin: string) {
    setBusy(true);
    setError(null);
    setLocked(false);
    try {
      await authApi.pinLogin(identifier.trim(), pin);
      // Full document navigation, NOT router.push. The API just set the
      // session cookies on this response; a client-side transition would
      // reuse the already-rendered server tree, which was built without
      // them, and the dashboard would bounce straight back to /login.
      hardNavigate(`/${locale}/dashboard`);
    } catch (err) {
      // The API deliberately does not distinguish a wrong PIN from an
      // unknown account, so the copy can't either. Only the lock is
      // distinguishable, because it changes what the caregiver should do.
      const code = err instanceof APIError ? err.code : "";
      if (code === "pin_locked") setLocked(true);
      else setError(t("incorrect"));
      setBusy(false);
    }
  }

  async function requestReset() {
    setBusy(true);
    try {
      await authApi.forgotPIN(identifier.trim());
      setStep("forgot-sent");
    } catch {
      // Even a failure here must not reveal anything about the account.
      setStep("forgot-sent");
    } finally {
      setBusy(false);
    }
  }

  if (step === "forgot-sent") {
    return (
      <div className="space-y-6 text-center">
        <AuthCompact />
        <p
          role="status"
          className="rounded-md bg-[var(--color-success-soft)] px-4 py-4 text-base text-[var(--color-success-ink)]"
        >
          {t("resetRequested")}
        </p>
        <button
          type="button"
          onClick={() => {
            setStep("identifier");
            setError(null);
          }}
          className="btn-base btn-secondary touch-target w-full text-base"
        >
          {t("back")}
        </button>
      </div>
    );
  }

  if (step === "pin") {
    const shown = identifier.trim();
    const backToIdentifier = () => {
      setStep("identifier");
      setError(null);
      setLocked(false);
    };
    return (
      // The keypad sits low on the screen, in thumb reach.
      <div className="flex flex-1 flex-col gap-5">
        <AuthBare />
        <div className="flex items-center gap-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] py-2 pr-1 pl-3" data-testid="pin-identity">
          <span
            aria-hidden="true"
            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-[var(--color-contrib-c1-soft)] text-[var(--color-contrib-c1-ink)]"
          >
            {/* No name before sign-in: a person, not the first digit. */}
            <UserRound size={24} />
          </span>
          <span className="min-w-0 flex-1 text-base font-semibold wrap-anywhere text-[var(--color-text)]">{maskIdentifier(shown)}</span>
          <button
            type="button"
            onClick={backToIdentifier}
            disabled={busy}
            aria-label={tSignin("changeIdentityAria")}
            className="touch-target shrink-0 rounded-md px-3 text-base font-semibold text-[var(--color-accent)] hover:bg-[var(--color-surface-hover)]"
          >
            {tSignin("changeIdentity")}
          </button>
        </div>
        <h2 className="text-center font-heading text-[22px] font-bold text-[var(--color-text)]">{t("enterPin")}</h2>

        {locked && (
          <div role="alert" className="flex gap-2 rounded-md bg-[var(--color-error-soft)] px-4 py-3 text-base text-[var(--color-error-ink)]" data-testid="pin-locked">
            <Lock size={20} aria-hidden="true" className="mt-0.5 shrink-0" />
            <span>
              <strong className="block font-semibold">{tSignin("lockedTitle")}</strong>
              {tSignin("lockedBody")}
            </span>
          </div>
        )}

        <PinPad onComplete={submitPin} disabled={busy} error={error} />

        <button
          type="button"
          onClick={requestReset}
          disabled={busy}
          className="touch-target mt-auto w-full rounded-md text-base font-semibold text-[var(--color-accent)] hover:bg-[var(--color-surface-hover)]"
        >
          {t("forgotPin")}
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={submitIdentifier} className="flex flex-1 flex-col gap-5">
      <AuthCompact />
      <h2 className="font-heading text-[22px] font-bold text-[var(--color-text)]">{title}</h2>
      {error && (
        <p
          role="alert"
          className="rounded-md bg-[var(--color-error-soft)] px-4 py-3 text-base text-[var(--color-error-ink)]"
        >
          {error}
        </p>
      )}

      <div>
        <label htmlFor="caregiver-identifier" className="block text-base font-medium text-[var(--color-text)]">
          {t("identifierLabel")}
        </label>
        {/* One field for a phone number or a username (spec §7), so the
            keyboard stays plain text: a username needs letters. The server
            decides which it is. */}
        <input
          id="caregiver-identifier"
          name="username"
          type="text"
          autoComplete="username"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required
          value={identifier}
          onChange={(e) => setIdentifier(e.target.value)}
          placeholder={t("identifierPlaceholder")}
          className="input-base mt-2 w-full text-base!"
        />
        <p className="mt-2 text-base text-[var(--color-text-muted)]">{t("identifierHint")}</p>
      </div>

      {/* Pinned to the bottom of the sheet: the thumb zone. */}
      <button type="submit" className="btn-base btn-primary touch-target mt-auto w-full text-base">
        {t("continue")}
      </button>
    </form>
  );
}
