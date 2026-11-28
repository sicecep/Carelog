"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { CircleCheck, Clock } from "lucide-react";
import { shiftApi } from "@/lib/api-client";
import { formatClock } from "@/lib/format-time";
import { BottomSheet } from "@/components/ui/BottomSheet";

// The API rejects longer handoff notes (internal/service/shift.go).
const HANDOFF_NOTE_MAX = 500;
const MINUTES_PER_HOUR = 60;
const MINUTE_MS = 60_000;

interface ShiftRowProps {
  workspaceId: string;
  caregiverId: string;
  /** The caller's open shift, if any. */
  active?: { checkedInAt: string; elapsedMinutes: number };
  /** Workspace IANA zone: shift times are wall-clock times there. */
  timezone: string;
}

/**
 * SFT-001 / SFT-002 on the caregiver Hari Ini (option B, approved
 * 2026-11-28): a row under the recipient card. Off shift it is the
 * DESIGN.md §8.8 "belum bertugas" banner (warning-soft) with "Mulai shift";
 * on shift it shows since when and for how long, and "Akhiri" opens a sheet
 * for the optional handoff note (SFT-003 shows it to the next caregiver).
 * Logging is never blocked by it: there is no check-in nudge.
 */
export function ShiftRow({ workspaceId, caregiverId, active, timezone }: ShiftRowProps) {
  const t = useTranslations("shifts");
  const locale = useLocale();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [note, setNote] = useState("");
  const [endedAt, setEndedAt] = useState("");
  const [elapsed, setElapsed] = useState(active?.elapsedMinutes ?? 0);

  // The server rendered the elapsed time; keep it ticking while the page
  // stays open (caregivers leave it open all day).
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setElapsed((m) => m + 1), MINUTE_MS);
    return () => clearInterval(id);
  }, [active]);

  const elapsedLabel = (minutes: number) => {
    const hours = Math.floor(minutes / MINUTES_PER_HOUR);
    const rest = minutes % MINUTES_PER_HOUR;
    return hours > 0 ? t("elapsedHM", { hours, minutes: rest }) : t("elapsedM", { minutes: rest });
  };

  const checkIn = async () => {
    setBusy(true);
    setError(null);
    try {
      await shiftApi.checkIn(workspaceId, caregiverId);
      router.refresh();
    } catch {
      setError(t("checkInError"));
    } finally {
      setBusy(false);
    }
  };

  const openEnd = () => {
    setError(null);
    setEndedAt(formatClock(new Date().toISOString(), locale, timezone));
    setSheetOpen(true);
  };

  const checkOut = async () => {
    setBusy(true);
    setError(null);
    try {
      await shiftApi.checkOut(workspaceId, caregiverId, note.trim() || undefined);
      setSheetOpen(false);
      setNote("");
      toast.success(t("endedToast"));
      router.refresh();
    } catch {
      setError(t("checkOutError"));
    } finally {
      setBusy(false);
    }
  };

  const since = active ? formatClock(active.checkedInAt, locale, timezone) : "";

  return (
    <section aria-label={t("rowLabel")} data-testid="shift-row" data-shift-status={active ? "active" : "off"}>
      <div
        className={`flex items-center gap-3 rounded-lg py-3 pr-3 pl-4 ${
          active ? "bg-[var(--color-success-soft)]" : "bg-[var(--color-warning-soft)]"
        }`}
      >
        <div className="min-w-0 flex-1">
          {/* The icon sits in the title line, not its own column, so the
              text keeps enough width beside the button at 360px. */}
          <p
            className={`flex items-center gap-1.5 text-base font-semibold ${
              active ? "text-[var(--color-success-ink)]" : "text-[var(--color-text)]"
            }`}
          >
            {active ? (
              <CircleCheck size={20} aria-hidden="true" className="shrink-0" />
            ) : (
              <Clock size={20} aria-hidden="true" className="shrink-0 text-[var(--color-warning-ink)]" />
            )}
            {active ? t("rowOnTitle", { time: since }) : t("rowOffTitle")}
          </p>
          <p className="text-base text-[var(--color-text-muted)]">
            {active ? elapsedLabel(elapsed) : t("rowOffHint")}
          </p>
        </div>
        {active ? (
          <button
            type="button"
            data-testid="end-shift-button"
            onClick={openEnd}
            disabled={busy}
            className="btn-base btn-secondary touch-target shrink-0 px-4!"
          >
            {t("end")}
          </button>
        ) : (
          <button
            type="button"
            data-testid="start-shift-button"
            onClick={checkIn}
            disabled={busy}
            className="btn-base btn-primary touch-target shrink-0 px-4!"
          >
            {busy ? t("starting") : t("start")}
          </button>
        )}
      </div>
      {error && !sheetOpen && (
        <p role="alert" className="mt-2 text-base text-[var(--color-error-ink)]">
          {error}
        </p>
      )}

      <BottomSheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        title={t("endTitle")}
        closeLabel={t("close")}
        preventDismiss={note.trim().length > 0}
      >
        <p className="text-base text-[var(--color-text-muted)]">
          {t("endRange", { from: since, to: endedAt, duration: elapsedLabel(elapsed) })}
        </p>
        <label htmlFor="handoff-note" className="mt-5 block text-base font-medium text-[var(--color-text)]">
          {t("handoffPrompt")}{" "}
          <span className="font-normal text-[var(--color-text-muted)]">{t("handoffOptional")}</span>
        </label>
        <textarea
          id="handoff-note"
          data-testid="handoff-note"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          maxLength={HANDOFF_NOTE_MAX}
          rows={4}
          placeholder={t("handoffPlaceholder")}
          className="mt-2 w-full rounded-md border-[1.5px] border-[var(--color-border-control)] bg-[var(--color-surface)] px-4 py-3 text-base text-[var(--color-text)] placeholder:text-[var(--color-text-muted)] focus:border-[var(--color-accent)]"
        />
        {error && (
          <p role="alert" className="mt-2 text-base text-[var(--color-error-ink)]">
            {error}
          </p>
        )}
        <div className="mt-5 flex flex-col gap-2">
          <button
            type="button"
            data-testid="handoff-confirm"
            onClick={checkOut}
            disabled={busy}
            className="btn-base btn-primary touch-target w-full"
          >
            {busy ? t("ending") : t("confirmEnd")}
          </button>
          <button
            type="button"
            onClick={() => setSheetOpen(false)}
            disabled={busy}
            className="btn-base btn-secondary touch-target w-full"
          >
            {t("cancel")}
          </button>
        </div>
      </BottomSheet>
    </section>
  );
}
