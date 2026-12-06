"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Loader2 } from "lucide-react";
import { pinResetApi, type PendingPINReset } from "@/lib/api-client";
import { formatClock } from "@/lib/format-time";

/**
 * Owner-facing approval list for caregiver PIN resets (AUTH-005).
 *
 * The approval returns a single-use token bound to the device that asked.
 * The owner reads it out to the caregiver (who is usually standing next to
 * them, or on the phone) — it is deliberately NOT emailed or auto-applied,
 * because approving must not by itself grant access to whoever asked.
 *
 * Initial data arrives as a prop from the server component (CLAUDE.md: fetch
 * in server components, not useEffect). This component only re-fetches after
 * the owner acts, which is a genuine event-driven refresh rather than a
 * render-time side effect.
 */
export function PinResetApprovals({
  workspaceId,
  initialItems,
  initialError = false,
  timezone,
}: {
  workspaceId: string;
  initialItems: PendingPINReset[];
  initialError?: boolean;
  /** Workspace IANA zone for "Diminta {time}". */
  timezone: string;
}) {
  const t = useTranslations("pinResets");
  const tTim = useTranslations("tim");
  const locale = useLocale();
  const [items, setItems] = useState<PendingPINReset[]>(initialItems);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [granted, setGranted] = useState<{ id: string; token: string } | null>(null);
  const [error, setError] = useState<string | null>(
    initialError ? t("loadError") : null,
  );

  async function refresh() {
    try {
      const res = await pinResetApi.list(workspaceId);
      setItems(res.data ?? []);
    } catch {
      setError(t("loadError"));
    }
  }

  async function approve(id: string) {
    setBusyId(id);
    setError(null);
    try {
      const res = await pinResetApi.approve(workspaceId, id);
      if (res.data?.reset_token) {
        setGranted({ id, token: res.data.reset_token });
      }
      await refresh();
    } catch {
      setError(t("approveError"));
    } finally {
      setBusyId(null);
    }
  }

  async function deny(id: string) {
    setBusyId(id);
    setError(null);
    try {
      await pinResetApi.deny(workspaceId, id);
      await refresh();
    } catch {
      setError(t("denyError"));
    } finally {
      setBusyId(null);
    }
  }

  // The page shows this section only while something is pending; after the
  // last decision it simply empties (the token panel, if any, stays).
  if (items.length === 0 && !granted && !error) return null;

  return (
    <section aria-labelledby="pin-resets-heading" className="mb-6 space-y-3" data-testid="pin-resets">
      {items.length > 0 && (
        <h2 id="pin-resets-heading" className="font-heading text-lg font-semibold text-[var(--color-text)]">
          {tTim("pinHeading", { count: items.length })}
        </h2>
      )}
      {error && (
        <p
          role="alert"
          className="rounded-md bg-[var(--color-error-soft)] px-4 py-3 text-base text-[var(--color-error-ink)]"
        >
          {error}
        </p>
      )}

      {granted && (
        <div
          role="status"
          data-testid="pin-reset-token"
          className="rounded-lg bg-[var(--color-success-soft)] px-4 py-4 text-[var(--color-success-ink)]"
        >
          <p className="text-base font-semibold">{t("approvedTitle")}</p>
          <p className="mt-1 text-base">{t("approvedBody")}</p>
          <p className="mt-3 select-all break-all rounded-md bg-[var(--color-surface)] px-3 py-2 font-mono text-base text-[var(--color-text)]">
            {granted.token}
          </p>
          <p className="mt-2 text-base">{t("approvedExpiry")}</p>
        </div>
      )}

      {items.map((item) => (
        <div
          key={item.id}
          data-testid="pin-reset-request"
          className="rounded-lg bg-[var(--color-warning-soft)] px-4 py-3 text-[var(--color-warning-ink)]"
        >
          <p className="text-base font-semibold wrap-anywhere">{tTim("pinForgot", { name: item.name })}</p>
          <p className="text-base wrap-anywhere">
            {tTim("pinRequested", { time: formatClock(item.requested_at, locale, timezone) })}
            {/* The device is what makes the decision reviewable: an
                unexpected one is the owner's cue to deny. */}
            {item.device_label && ` · ${item.device_label}`}
          </p>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => approve(item.id)}
              disabled={busyId === item.id}
              aria-busy={busyId === item.id}
              className="btn-base btn-primary touch-target text-base"
            >
              {busyId === item.id && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
              {t("approve")}
            </button>
            <button
              type="button"
              onClick={() => deny(item.id)}
              disabled={busyId === item.id}
              className="btn-base btn-secondary touch-target text-base"
            >
              {t("deny")}
            </button>
          </div>
        </div>
      ))}
    </section>
  );
}
