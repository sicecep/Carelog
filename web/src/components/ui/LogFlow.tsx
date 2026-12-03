"use client";

// The log + incident flow behind every "Catat" button: the logging sheet and
// the incident sheet. Shared by the recipient page's action bar and the home
// screen's quick-log tiles, which render their own buttons through `children`.
// (The SFT-001 "start your shift first?" nudge was removed with the shift card
// in phase 1 of the Hari Ini redesign: docs/design/hari-ini-pengasuh.md §6.)

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { LoggingSheet } from "@/components/ui/LoggingSheet";
import type { AlreadyLogged } from "@/lib/already-logged";
import { IncidentSheet } from "@/components/ui/IncidentSheet";
import type { LogCategory, Module } from "@/lib/constants.generated";

export interface LogFlowControls {
  /** Open the logging sheet, optionally straight on one category. */
  openLogging: (category?: LogCategory) => void;
  openIncident: () => void;
  /** The category just saved, for about a second: its Hari Ini tile flashes. */
  justLogged?: LogCategory;
}

// How long a tile stays highlighted after its entry is saved (spec §3 "Saved").
const FLASH_MS = 1200;

interface LogFlowProps {
  recipientId: string;
  /** "untuk {name}" in the sheet header. */
  recipientName: string;
  workspaceId: string;
  /** The recipient's enabled modules: what the logging sheet offers. */
  modules: readonly Module[];
  /** Today's latest entry by someone else, for the "Sudah dicatat" banner. */
  alreadyLogged?: Partial<Record<LogCategory, AlreadyLogged>>;
  children: (controls: LogFlowControls) => ReactNode;
}

export function LogFlow({ recipientId, recipientName, workspaceId, modules, alreadyLogged, children }: LogFlowProps) {
  const router = useRouter();

  const [loggingOpen, setLoggingOpen] = useState(false);
  // A fresh key per opening remounts the sheet, so `initialCategory` (read
  // once on mount) applies to this opening only.
  const [sheetKey, setSheetKey] = useState(0);
  const [category, setCategory] = useState<LogCategory | undefined>(undefined);
  const [incidentOpen, setIncidentOpen] = useState(false);
  const [justLogged, setJustLogged] = useState<LogCategory | undefined>(undefined);
  const flashTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (flashTimer.current) clearTimeout(flashTimer.current);
  }, []);

  // The Server Component page owns the data; refresh re-runs its fetches so
  // a new entry/incident appears without a manual reload.
  const handleRefresh = useCallback(() => {
    router.refresh();
  }, [router]);

  const handleLogged = useCallback(
    (cat: LogCategory) => {
      router.refresh();
      setJustLogged(cat);
      if (flashTimer.current) clearTimeout(flashTimer.current);
      flashTimer.current = setTimeout(() => setJustLogged(undefined), FLASH_MS);
    },
    [router]
  );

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
      {children({ openLogging, openIncident: () => setIncidentOpen(true), justLogged })}


      <LoggingSheet
        key={sheetKey}
        open={loggingOpen}
        onClose={() => setLoggingOpen(false)}
        recipientId={recipientId}
        recipientName={recipientName}
        workspaceId={workspaceId}
        modules={modules}
        onLogged={handleLogged}
        initialCategory={category}
        alreadyLogged={alreadyLogged}
      />
      <IncidentSheet
        open={incidentOpen}
        onClose={() => setIncidentOpen(false)}
        recipientId={recipientId}
        workspaceId={workspaceId}
        onLogged={handleRefresh}
      />
    </>
  );
}
