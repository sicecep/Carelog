"use client";

// The log + incident flow behind every "Catat" button: the logging sheet and
// the incident sheet. Shared by the recipient page's action bar and the home
// screen's quick-log tiles, which render their own buttons through `children`.
// (The SFT-001 "start your shift first?" nudge was removed with the shift card
// in phase 1 of the Hari Ini redesign: docs/design/hari-ini-pengasuh.md §6.)

import { useCallback, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { LoggingSheet } from "@/components/ui/LoggingSheet";
import { IncidentSheet } from "@/components/ui/IncidentSheet";
import type { LogCategory, Module } from "@/lib/constants.generated";

export interface LogFlowControls {
  /** Open the logging sheet, optionally straight on one category. */
  openLogging: (category?: LogCategory) => void;
  openIncident: () => void;
}

interface LogFlowProps {
  recipientId: string;
  workspaceId: string;
  /** The recipient's enabled modules: what the logging sheet offers. */
  modules: readonly Module[];
  children: (controls: LogFlowControls) => ReactNode;
}

export function LogFlow({ recipientId, workspaceId, modules, children }: LogFlowProps) {
  const router = useRouter();

  const [loggingOpen, setLoggingOpen] = useState(false);
  // A fresh key per opening remounts the sheet, so `initialCategory` (read
  // once on mount) applies to this opening only.
  const [sheetKey, setSheetKey] = useState(0);
  const [category, setCategory] = useState<LogCategory | undefined>(undefined);
  const [incidentOpen, setIncidentOpen] = useState(false);

  // The Server Component page owns the data; refresh re-runs its fetches so
  // a new entry/incident appears without a manual reload.
  const handleLogged = useCallback(() => {
    router.refresh();
  }, [router]);

  const showSheet = useCallback(() => {
    setSheetKey((k) => k + 1);
    setLoggingOpen(true);
  }, []);

  const openLogging = useCallback(
    (cat?: LogCategory) => {
      setCategory(cat);
      showSheet();
    },
    [showSheet]
  );

  return (
    <>
      {children({ openLogging, openIncident: () => setIncidentOpen(true) })}


      <LoggingSheet
        key={sheetKey}
        open={loggingOpen}
        onClose={() => setLoggingOpen(false)}
        recipientId={recipientId}
        workspaceId={workspaceId}
        modules={modules}
        onLogged={handleLogged}
        initialCategory={category}
      />
      <IncidentSheet
        open={incidentOpen}
        onClose={() => setIncidentOpen(false)}
        recipientId={recipientId}
        workspaceId={workspaceId}
        onLogged={handleLogged}
      />
    </>
  );
}
