"use client";

import { useSyncExternalStore } from "react";
import { readRejectionReason } from "@/lib/rejection-reason";

const noopSubscribe = () => () => {};

/** The admin's reason on the "Ditolak" page, when sign-in passed one on. */
export function RejectionReason({ label }: { label: string }) {
  // Browser-only storage: the server render shows nothing, then the client
  // fills it in without a hydration mismatch.
  const reason = useSyncExternalStore(noopSubscribe, readRejectionReason, () => "");
  if (!reason) return null;
  return (
    <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] px-4 py-3 text-left" data-testid="rejection-reason">
      <p className="text-base text-[var(--color-text-muted)]">{label}</p>
      <p className="text-base wrap-anywhere text-[var(--color-text)]">{reason}</p>
    </div>
  );
}
