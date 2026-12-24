"use client";

// "Unduh PDF" on the Linimasa (docs/design/timeline-export.md, mockups in
// docs/design/timeline-export-mockups/). Owner only; Free sees a locked card.
// Validation mirrors the API so a bad range never leaves the phone.

import { useState } from "react";
import { useTranslations } from "next-intl";
import { CircleAlert, Download, LoaderCircle, Lock } from "lucide-react";
import { toast } from "sonner";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { APIError } from "@/lib/api-client";
import { dayInTimezone, shiftDay } from "@/lib/day";
import {
  DEFAULT_EXPORT_DAYS,
  MAX_EXPORT_DAYS,
  exportTimelinePdf,
  saveBlob,
  validateExportRange,
  type ExportError,
  type ExportErrors,
} from "@/lib/timeline-export";
import { cn } from "@/lib/utils";

export interface TimelineExportSheetProps {
  workspaceId: string;
  recipientId: string;
  recipientName: string;
  /** Workspace IANA zone: the sheet may stay open past midnight. */
  timezone: string;
  /** The plan's history window; null on Pro. */
  historyDays: number | null;
  /** False on plans without the export (Free): the sheet shows a locked card. */
  allowed: boolean;
}

/** Maps a server validation message ("to: at most 31 days per file") to field errors. */
function errorsFromServer(message: string): ExportErrors {
  if (message.includes("days per file")) return { to: "maxDays" };
  if (message.includes("days back")) return { from: "history" };
  if (message.includes("future")) return { to: "future" };
  if (message.includes("after")) return { from: "order" };
  return {};
}

export function TimelineExportSheet({
  workspaceId,
  recipientId,
  recipientName,
  timezone,
  historyDays,
  allowed,
}: TimelineExportSheetProps) {
  const t = useTranslations("timelineExport");
  const today = () => dayInTimezone(new Date(), timezone);
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [errors, setErrors] = useState<ExportErrors>({});
  const [busy, setBusy] = useState(false);

  const show = () => {
    const now = today();
    setFrom(shiftDay(now, -(DEFAULT_EXPORT_DAYS - 1)));
    setTo(now);
    setErrors({});
    setOpen(true);
  };

  const download = async () => {
    const found = validateExportRange(from, to, today(), historyDays);
    setErrors(found);
    if (found.from || found.to) return;
    setBusy(true);
    try {
      const { blob, filename } = await exportTimelinePdf(workspaceId, recipientId, from, to);
      saveBlob(blob, filename);
      setOpen(false);
    } catch (err) {
      const fields = err instanceof APIError && err.code === "validation_error" ? errorsFromServer(err.message) : {};
      if (fields.from || fields.to) setErrors(fields);
      else toast.error(t("failed"));
    } finally {
      setBusy(false);
    }
  };

  const message = (e: ExportError) => t(`error.${e}`, { days: e === "maxDays" ? MAX_EXPORT_DAYS : (historyDays ?? 0) });
  const fieldError = errors.from ?? errors.to;

  const dateInput = (name: "from" | "to", value: string, set: (v: string) => void) => {
    const id = `timeline-export-${name}`;
    const bad = !!errors[name];
    return (
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="mb-2 block text-base font-semibold text-[var(--color-text)]">
          {t(name)}
        </label>
        <input
          id={id}
          type="date"
          value={value}
          max={today()}
          onChange={(e) => {
            set(e.target.value);
            setErrors({});
          }}
          aria-invalid={bad}
          aria-describedby={bad ? "timeline-export-error" : "timeline-export-hint"}
          data-testid={id}
          className={cn("input-base w-full", bad && "border-[var(--color-error)] focus:border-[var(--color-error)]")}
        />
      </div>
    );
  };

  return (
    <>
      <button
        type="button"
        onClick={show}
        data-testid="timeline-export-trigger"
        className="btn-base btn-secondary min-h-12 shrink-0 gap-1.5 px-3.5 text-base"
      >
        <Download size={20} aria-hidden="true" />
        {t("button")}
      </button>
      <BottomSheet
        open={open}
        onClose={() => !busy && setOpen(false)}
        preventDismiss={busy}
        title={t("title")}
        subtitle={recipientName}
        closeLabel={t("close")}
        footer={
          allowed ? (
            <button
              type="button"
              onClick={download}
              disabled={busy}
              data-testid="timeline-export-submit"
              className="btn-base btn-primary touch-target w-full gap-2 text-base"
            >
              {busy ? (
                <LoaderCircle size={24} aria-hidden="true" className="animate-spin" />
              ) : (
                <Download size={24} aria-hidden="true" />
              )}
              {busy ? t("preparing") : t("button")}
            </button>
          ) : undefined
        }
      >
        {allowed ? (
          <div className="space-y-4" data-testid="timeline-export-form">
            <div className="flex gap-2.5">
              {dateInput("from", from, setFrom)}
              {dateInput("to", to, setTo)}
            </div>
            {fieldError ? (
              <p id="timeline-export-error" role="alert" className="flex items-start gap-1.5 text-base text-[var(--color-error)]">
                <CircleAlert size={20} aria-hidden="true" className="mt-0.5 shrink-0" />
                {message(fieldError)}
              </p>
            ) : (
              <p id="timeline-export-hint" className="text-base text-[var(--color-text-muted)]">
                {t("hint", { days: MAX_EXPORT_DAYS })}
              </p>
            )}
            <p className="text-base text-[var(--color-text-muted)]">{t("contents")}</p>
          </div>
        ) : (
          <section className="card space-y-2" data-testid="timeline-export-locked">
            <span className="mb-1 inline-flex h-11 w-11 items-center justify-center rounded-[var(--radius-md)] bg-[var(--color-warning-soft)] text-[var(--color-warning-ink)]">
              <Lock size={24} aria-hidden="true" />
            </span>
            <h2 className="font-heading text-lg font-semibold text-[var(--color-text)]">{t("lockedTitle")}</h2>
            <p className="text-base text-[var(--color-text)]">{t("lockedBody")}</p>
            <p className="text-base text-[var(--color-text-muted)]">{t("lockedHint")}</p>
          </section>
        )}
      </BottomSheet>
    </>
  );
}
