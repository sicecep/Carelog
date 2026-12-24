"use client";

// The health card inside the incident sheet (docs/design/health-records.md
// §3.3): a compact read view for a High or Emergency report. Loaded when the
// step is opened, never before, and a failure never blocks the report.

import { useCallback, useState } from "react";
import { useTranslations } from "next-intl";
import { CircleAlert, Loader2, RotateCw } from "lucide-react";
import { healthApi, type OwnerContact, type StoredHealthCard } from "@/lib/health";
import { HealthCardView } from "./HealthCardView";

type State =
  | { kind: "idle" }
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "ready"; card: StoredHealthCard | null; owner: OwnerContact | null };

/** State plus a loader to call from the button that opens the step. */
export function useIncidentHealthCard(workspaceId: string, recipientId: string) {
  const [state, setState] = useState<State>({ kind: "idle" });
  const load = useCallback(async () => {
    setState({ kind: "loading" });
    try {
      const [card, overview] = await Promise.all([
        healthApi.card(workspaceId, recipientId),
        healthApi.overview(workspaceId, recipientId),
      ]);
      setState({ kind: "ready", card: card.data, owner: overview.data?.owner ?? null });
    } catch {
      setState({ kind: "failed" });
    }
  }, [workspaceId, recipientId]);
  return { state, load };
}

export function IncidentHealthCard({ state, onRetry }: { state: State; onRetry: () => void }) {
  const t = useTranslations("health");

  if (state.kind === "ready") {
    return (
      <div className="pb-1">
        <HealthCardView card={state.card} owner={state.owner} locked={state.card?.locked} compact />
      </div>
    );
  }
  if (state.kind === "failed") {
    return (
      <div role="alert" data-testid="health-load-error" className="space-y-3 pb-1">
        <p className="flex items-start gap-2 text-base text-[var(--color-error-ink)]">
          <CircleAlert size={22} aria-hidden="true" className="mt-0.5 shrink-0" />
          {t("loadError")}
        </p>
        <button type="button" onClick={onRetry} className="btn-base btn-secondary touch-target w-full text-base">
          <RotateCw size={20} aria-hidden="true" />
          {t("retry")}
        </button>
      </div>
    );
  }
  return (
    <p role="status" className="flex items-center gap-2 pb-1 text-base text-[var(--color-text-muted)]">
      <Loader2 size={20} aria-hidden="true" className="animate-spin" />
      {t("loading")}
    </p>
  );
}
