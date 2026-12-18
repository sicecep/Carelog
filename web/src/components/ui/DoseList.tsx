"use client";

// Obat hari ini (step 2 mockup 14, step 1 mockup 3): one row per dose with
// its time, the medicine and what happened. Recordable rows open DoseSheet.
// Never red and never "Terlewat": an overdue dose reads "Belum dicatat" in
// the warning tone (PRD §6.12).

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Check, CircleAlert, Loader2, RotateCcw } from "lucide-react";
import { cn } from "@/lib/utils";
import { recipientApi } from "@/lib/api-client";
import { dayInTimezone } from "@/lib/day";
import { firstName } from "@/lib/today";
import { formatDoseTime, isRecorded, type DoseView } from "@/lib/medication";
import { DoseSheet } from "./DoseSheet";

export interface DoseListProps {
  doses: DoseView[];
  workspaceId: string;
  recipientId: string;
  viewerId: string;
  timezone: string;
  /** Viewers never get here; kept explicit so a list can be read-only. */
  canRecord: boolean;
  /** Opens a dose from outside the list (the Hari Ini "Catat obat ini" button). */
  selected?: DoseView | null;
  onSelectedChange?: (dose: DoseView | null) => void;
}

const TAG = "inline-flex min-h-8 items-center gap-1.5 rounded-sm px-2 py-1 text-base font-medium";

export function DoseList({ doses, workspaceId, recipientId, viewerId, timezone, canRecord, selected, onSelectedChange }: DoseListProps) {
  const t = useTranslations("health");
  const locale = useLocale();
  const router = useRouter();
  const [ownOpen, setOwnOpen] = useState<DoseView | null>(null);
  const [undoing, setUndoing] = useState<string | null>(null);
  const open = selected !== undefined ? selected : ownOpen;
  const setOpen = onSelectedChange ?? setOwnOpen;
  const today = dayInTimezone(new Date(), timezone);
  const time = (iso: string) => formatDoseTime(iso, locale, timezone);

  const undo = async (d: DoseView) => {
    if (!d.entry_id) return;
    setUndoing(d.entry_id);
    try {
      await recipientApi.deleteEntry(workspaceId, recipientId, d.entry_id);
      toast.success(t("doseUndone"));
      router.refresh();
    } catch {
      toast.error(t("doseUndoFailed"));
    } finally {
      setUndoing(null);
    }
  };

  const status = (d: DoseView) => {
    if (isRecorded(d)) {
      const mine = d.recorded_by?.id === viewerId;
      const name = mine ? t("you") : firstName(d.recorded_by?.name) || t("someone");
      return (
        <span
          className={cn(
            TAG,
            d.status === "given"
              ? "bg-[var(--color-success-soft)] text-[var(--color-success-ink)]"
              : "bg-[var(--color-surface-hover)] text-[var(--color-text)]"
          )}
        >
          {d.status === "given" && <Check size={18} aria-hidden="true" />}
          {t("doseRecordedBy", { status: t(`doseStatus.${d.status}`), time: d.recorded_at ? time(d.recorded_at) : "", name })}
        </span>
      );
    }
    // A dose past its window is always overdue too, so this covers it.
    if (d.overdue || d.status === "unrecorded") {
      return (
        <span className={cn(TAG, "bg-[var(--color-warning-soft)] text-[var(--color-warning-ink)]")}>
          <CircleAlert size={18} aria-hidden="true" />
          {t("doseUnrecorded")}
        </span>
      );
    }
    if (d.recordable) {
      return <span className={cn(TAG, "bg-[var(--color-accent-soft)] text-[var(--color-accent-ink)]")}>{t("doseRecordNow")}</span>;
    }
    return <span className={cn(TAG, "bg-[var(--color-surface-hover)] text-[var(--color-text)]")}>{t("doseLater", { time: time(d.due_at) })}</span>;
  };

  if (doses.length === 0) {
    return (
      <p className="card text-base text-[var(--color-text-muted)]" data-testid="dose-empty">
        {t("dosesEmptyToday")}
      </p>
    );
  }

  return (
    <>
      <ul className="card divide-y divide-[var(--color-border)] p-0" data-testid="dose-list">
        {doses.map((d) => {
          const key = `${d.plan_id}-${d.due_at}`;
          const tappable = canRecord && d.recordable && !isRecorded(d);
          const canUndo =
            isRecorded(d) && d.entry_id && d.recorded_by?.id === viewerId && d.recorded_at && dayInTimezone(new Date(d.recorded_at), timezone) === today;
          const body = (
            <>
              <span className="w-14 shrink-0 pt-0.5 text-base font-semibold tabular-nums text-[var(--color-text)]">{time(d.due_at)}</span>
              <span className="min-w-0 flex-1 wrap-anywhere">
                <span className="block text-base font-semibold text-[var(--color-text)]">{d.name}</span>
                <span className="block text-base text-[var(--color-text-muted)]">
                  {[d.dose_text, d.meal_instruction ? t(`meal.${d.meal_instruction}`) : ""].filter(Boolean).join(" · ")}
                </span>
                <span className="mt-1 block">{status(d)}</span>
                {d.note && <span className="mt-1 block text-base text-[var(--color-text-muted)]">“{d.note}”</span>}
              </span>
            </>
          );
          return (
            <li key={key} data-testid="dose-row" data-status={d.status}>
              {tappable ? (
                <button
                  type="button"
                  onClick={() => setOpen(d)}
                  className="flex min-h-[72px] w-full items-start gap-3 px-4 py-3 text-left transition-colors hover:bg-[var(--color-surface-hover)]"
                >
                  {body}
                </button>
              ) : (
                <div className="flex min-h-[72px] items-start gap-3 px-4 py-3">{body}</div>
              )}
              {canUndo && (
                <div className="-mt-2 px-4 pb-2 pl-[5.25rem]">
                  <button
                    type="button"
                    onClick={() => void undo(d)}
                    disabled={undoing === d.entry_id}
                    aria-busy={undoing === d.entry_id}
                    data-testid="dose-undo"
                    className="btn-base btn-ghost touch-target justify-start px-0 text-base"
                  >
                    {undoing === d.entry_id ? <Loader2 size={20} aria-hidden="true" className="animate-spin" /> : <RotateCcw size={20} aria-hidden="true" />}
                    {t("doseUndo")}
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <DoseSheet dose={open} onClose={() => setOpen(null)} workspaceId={workspaceId} recipientId={recipientId} timezone={timezone} />
    </>
  );
}
