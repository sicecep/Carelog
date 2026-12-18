"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { CircleAlert, Loader2 } from "lucide-react";

interface HealthConsentProps {
  recipientName: string;
  onAccept: () => void;
  busy: boolean;
  /** Shown above the button when accepting failed. */
  error?: string | null;
}

/**
 * Consent step shown inside a health sheet before the first save
 * (docs/design/health-records.md §3.2). The button stays disabled until
 * the box is ticked.
 */
export function HealthConsent({ recipientName, onAccept, busy, error }: HealthConsentProps) {
  const t = useTranslations("health");
  const [agreed, setAgreed] = useState(false);

  return (
    <div className="space-y-4 pb-1" data-testid="health-consent">
      <h3 className="text-lg font-semibold text-[var(--color-text)]">{t("consentTitle")}</h3>
      <p className="text-base text-[var(--color-text)]">{t("consentBody", { name: recipientName })}</p>
      <label className="flex min-h-14 cursor-pointer items-start gap-3 rounded-md bg-[var(--color-bg)] px-4 py-3 text-base text-[var(--color-text)]">
        <input
          type="checkbox"
          checked={agreed}
          onChange={(e) => setAgreed(e.target.checked)}
          data-testid="health-consent-check"
          className="mt-0.5 h-6 w-6 shrink-0 accent-[var(--color-accent)]"
        />
        <span>{t("consentCheck", { name: recipientName })}</span>
      </label>
      {error && (
        <p role="alert" className="flex gap-2 text-base text-[var(--color-error-ink)]">
          <CircleAlert size={20} aria-hidden="true" className="mt-0.5 shrink-0" />
          {error}
        </p>
      )}
      <button
        type="button"
        onClick={onAccept}
        disabled={!agreed || busy}
        aria-busy={busy}
        data-testid="health-consent-accept"
        className="btn-base btn-primary touch-target w-full text-base"
      >
        {busy && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
        {t("consentAccept")}
      </button>
    </div>
  );
}
