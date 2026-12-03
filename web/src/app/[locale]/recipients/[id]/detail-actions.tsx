"use client";

// Action layer for the recipient detail page: two fixed action buttons (log
// activity + report incident). The sheets live in LogFlow, shared with the
// home screen's quick-log tiles.

import { useTranslations } from "next-intl";
import { Plus, OctagonAlert } from "lucide-react";
import type { Module } from "@/lib/constants.generated";
import { LogFlow } from "@/components/ui/LogFlow";
import type { AlreadyLogged } from "@/lib/already-logged";
import type { LogCategory } from "@/lib/constants.generated";

interface DetailActionsProps {
  recipientId: string;
  recipientName: string;
  workspaceId: string;
  /** The recipient's enabled modules: what the logging sheet offers. */
  modules: Module[];
  /** First name of the owner an incident goes to; undefined when the viewer is the owner. */
  ownerName?: string;
  /** Today's latest entry by someone else; empty when viewing another day. */
  alreadyLogged: Partial<Record<LogCategory, AlreadyLogged>>;
}

export function DetailActions({
  recipientId,
  recipientName,
  workspaceId,
  modules,
  ownerName,
  alreadyLogged,
}: DetailActionsProps) {
  const t = useTranslations("logging");
  const tIncidents = useTranslations("incidents");

  return (
    <LogFlow
      recipientId={recipientId}
      recipientName={recipientName}
      workspaceId={workspaceId}
      modules={modules}
      alreadyLogged={alreadyLogged}
      ownerName={ownerName}
    >
      {/* Fixed action bar. 56px+ targets, text + icon (never icon-only) per
          the "Bu Sari" accessibility bar. */}
      {({ openLogging, openIncident }) => (
          <div className="fixed inset-x-0 bottom-0 z-40 border-t border-[var(--color-border)] bg-[var(--color-surface)] p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
            <div className="mx-auto flex max-w-5xl gap-3">
              <button
                type="button"
                onClick={() => openLogging()}
                data-testid="open-logging"
                className="btn-base btn-primary touch-target flex-[2] text-base"
              >
                <Plus size={22} aria-hidden="true" className="shrink-0" />
                <span className="ml-1">{t("open")}</span>
              </button>
              <button
                type="button"
                onClick={openIncident}
                data-testid="open-incident"
                className="btn-base btn-danger touch-target flex-[1] text-base"
              >
                <OctagonAlert size={22} aria-hidden="true" className="shrink-0" />
                <span className="ml-1">{tIncidents("reportShort")}</span>
              </button>
            </div>
          </div>
      )}
    </LogFlow>
  );
}
