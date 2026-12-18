"use client";

// Catat dosis (step 1 mockup 4; already recorded: step 2 mockup 13). One tap
// on a status saves straight away, so "Diberikan" takes two taps from the
// list. The optional note sits above the buttons so it goes with the tap.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Check, CircleAlert, Loader2 } from "lucide-react";
import { APIError } from "@/lib/api-client";
import {
  formatDoseTime,
  MEDICATION_LIMITS,
  medicationApi,
  type DoseView,
  type RecordableStatus,
} from "@/lib/medication";
import { BottomSheet } from "./BottomSheet";

interface DoseSheetProps {
  dose: DoseView | null;
  onClose: () => void;
  workspaceId: string;
  recipientId: string;
  timezone: string;
}

const STATUSES: RecordableStatus[] = ["given", "refused", "skipped"];

export function DoseSheet(props: DoseSheetProps) {
  if (!props.dose) return null;
  return <DoseForm key={`${props.dose.plan_id}-${props.dose.due_at}`} {...props} dose={props.dose} />;
}

function DoseForm({ dose, onClose, workspaceId, recipientId, timezone }: DoseSheetProps & { dose: DoseView }) {
  const t = useTranslations("health");
  const locale = useLocale();
  const router = useRouter();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<RecordableStatus | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [already, setAlready] = useState<{ name: string; time: string } | null>(null);

  const subtitle = [dose.dose_text, dose.meal_instruction ? t(`meal.${dose.meal_instruction}`) : "", t("doseSchedule", { time: formatDoseTime(dose.due_at, locale, timezone) })]
    .filter(Boolean)
    .join(" · ");

  const record = async (status: RecordableStatus) => {
    setBusy(status);
    setFailed(null);
    try {
      await medicationApi.recordDose(workspaceId, recipientId, { plan_id: dose.plan_id, due_at: dose.due_at, status, note: note.trim() });
      onClose();
      toast.success(t("doseSaved", { status: t(`doseStatus.${status}`), name: dose.name }));
      router.refresh();
    } catch (err) {
      if (err instanceof APIError && err.code === "dose_already_recorded") {
        const name = typeof err.details?.recorded_by_name === "string" && err.details.recorded_by_name ? err.details.recorded_by_name : t("someone");
        const at = typeof err.details?.recorded_at === "string" ? formatDoseTime(err.details.recorded_at, locale, timezone) : "";
        setAlready({ name, time: at });
        router.refresh();
      } else if (err instanceof APIError && err.code === "validation_error" && err.message.startsWith("due_at")) {
        setFailed(t("doseOutsideWindow"));
        router.refresh();
      } else {
        setFailed(t("doseFailed"));
      }
    } finally {
      setBusy(null);
    }
  };

  if (already) {
    return (
      <BottomSheet
        open
        onClose={onClose}
        title={dose.name}
        subtitle={subtitle}
        closeLabel={t("close")}
        footer={
          <button type="button" autoFocus onClick={onClose} data-testid="dose-already-close" className="btn-base btn-primary touch-target w-full text-base">
            {t("close")}
          </button>
        }
      >
        <div
          role="status"
          data-testid="dose-already"
          className="flex gap-2.5 rounded-lg bg-[var(--color-success-soft)] p-4 text-base text-[var(--color-success-ink)]"
        >
          <Check size={22} aria-hidden="true" className="mt-0.5 shrink-0" />
          <div>
            <p className="font-semibold">{t("doseAlreadyTitle", already)}</p>
            <p>{t("doseAlreadyBody")}</p>
          </div>
        </div>
      </BottomSheet>
    );
  }

  return (
    <BottomSheet
      open
      onClose={() => !busy && onClose()}
      preventDismiss={note.trim() !== ""}
      title={dose.name}
      subtitle={subtitle}
      closeLabel={t("close")}
      footer={<p className="text-base text-[var(--color-text-muted)]">{t("doseFooter")}</p>}
    >
      <div className="space-y-4 pb-1" data-testid="dose-sheet">
        {failed && (
          <p role="alert" className="flex gap-2 rounded-md bg-[var(--color-error-soft)] px-4 py-3 text-base text-[var(--color-error-ink)]">
            <CircleAlert size={22} aria-hidden="true" className="mt-0.5 shrink-0" />
            {failed}
          </p>
        )}
        <div>
          <label htmlFor="dose-note" className="mb-2 block text-base font-semibold text-[var(--color-text)]">
            {t("doseNote")}
          </label>
          <textarea
            id="dose-note"
            rows={2}
            value={note}
            maxLength={MEDICATION_LIMITS.doseNote}
            placeholder={t("doseNoteHint")}
            onChange={(e) => setNote(e.target.value)}
            className="input-base h-auto! w-full resize-none py-3!"
          />
        </div>
        <div className="grid gap-3">
          {STATUSES.map((status) => (
            <button
              key={status}
              type="button"
              onClick={() => void record(status)}
              disabled={busy !== null}
              aria-busy={busy === status}
              data-testid={`dose-${status}`}
              className={`btn-base touch-target w-full text-base ${status === "given" ? "btn-primary" : "btn-secondary"}`}
            >
              {busy === status ? <Loader2 size={20} aria-hidden="true" className="animate-spin" /> : status === "given" && <Check size={20} aria-hidden="true" />}
              {t(`doseStatus.${status}`)}
            </button>
          ))}
        </div>
      </div>
    </BottomSheet>
  );
}
