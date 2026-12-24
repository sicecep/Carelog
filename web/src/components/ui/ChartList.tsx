"use client";

// "Semua catatan" under a chart (mockups 23–24), newest first. Weighings
// carry a delete button for the owner with a confirm step; daily entries are
// deleted from Linimasa.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { CircleAlert, Loader2, Trash2 } from "lucide-react";
import { chartsApi } from "@/lib/charts";
import { BottomSheet } from "./BottomSheet";

export interface ChartListRow {
  id: string;
  /** "134/82 mmHg", "61,5 kg". */
  value: string;
  /** "17 Des, 07.05 · Anda". */
  meta: string;
  /** Set on weighings the owner may delete: the confirm text. */
  deleteBody?: string;
}

interface ChartListProps {
  rows: ChartListRow[];
  workspaceId: string;
  recipientId: string;
}

export function ChartList({ rows, workspaceId, recipientId }: ChartListProps) {
  const t = useTranslations("health");
  const router = useRouter();
  const [deleting, setDeleting] = useState<ChartListRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  const remove = async () => {
    if (!deleting) return;
    setBusy(true);
    setFailed(false);
    try {
      await chartsApi.removeMeasurement(workspaceId, recipientId, deleting.id);
      setDeleting(null);
      toast.success(t("measurementDeleted"));
      router.refresh();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <ul className="card divide-y divide-[var(--color-border)] p-0" data-testid="chart-list">
        {rows.map((r, i) => (
          <li key={r.id} className="flex min-h-[56px] items-center gap-2 py-2 pl-4 pr-2" data-testid={`chart-row-${i}`}>
            <span className="min-w-0 flex-1">
              <span className="block text-base font-semibold text-[var(--color-text)]">{r.value}</span>
              <span className="block text-base text-[var(--color-text-muted)]">{r.meta}</span>
            </span>
            {r.deleteBody && (
              <button
                type="button"
                onClick={() => {
                  setFailed(false);
                  setDeleting(r);
                }}
                aria-label={t("measurementDeleteAria", { what: `${r.value}, ${r.meta}` })}
                data-testid={`chart-row-delete-${i}`}
                className="btn-base btn-icon btn-ghost touch-target shrink-0 text-[var(--color-text-muted)]"
              >
                <Trash2 size={22} aria-hidden="true" />
              </button>
            )}
          </li>
        ))}
      </ul>

      <BottomSheet
        open={deleting !== null}
        onClose={() => !busy && setDeleting(null)}
        title={t("measurementDeleteTitle")}
        closeLabel={t("close")}
        footer={
          <div className="grid grid-cols-1 gap-3">
            <button
              type="button"
              autoFocus
              onClick={() => setDeleting(null)}
              data-testid="measurement-delete-cancel"
              className="btn-base btn-primary touch-target text-base"
            >
              {t("cancel")}
            </button>
            <button
              type="button"
              onClick={() => void remove()}
              disabled={busy}
              aria-busy={busy}
              data-testid="measurement-delete-confirm"
              className="btn-base btn-danger touch-target text-base"
            >
              {busy ? <Loader2 size={20} aria-hidden="true" className="animate-spin" /> : <Trash2 size={20} aria-hidden="true" />}
              {t("measurementDelete")}
            </button>
          </div>
        }
      >
        {failed && (
          <p role="alert" className="mb-3 flex gap-2 rounded-md bg-[var(--color-error-soft)] px-4 py-3 text-base text-[var(--color-error-ink)]">
            <CircleAlert size={22} aria-hidden="true" className="mt-0.5 shrink-0" />
            {t("deleteFailed")}
          </p>
        )}
        <p className="pb-1 text-base text-[var(--color-text-muted)]">{deleting?.deleteBody}</p>
      </BottomSheet>
    </>
  );
}
