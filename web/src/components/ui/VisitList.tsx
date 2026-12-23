"use client";

// Kunjungan dokter list (docs/design/health-records.md §5, mockup 16). Owner
// only. A card's text opens the edit sheet; its thumbnails (when it has
// photos) sit outside that button, so each is its own target.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useLocale, useTranslations } from "next-intl";
import { ChevronRight, Lock, Plus, Stethoscope } from "lucide-react";
import { healthFilesApi } from "@/lib/health-files";
import { formatVisitDay, VISIT_LIMITS, type Visit } from "@/lib/visits";
import { HealthPhotos } from "./HealthPhotos";
import { VisitSheet, type VisitSheetProps } from "./VisitSheet";

interface VisitListProps extends Omit<VisitSheetProps, "open" | "onClose" | "visit"> {
  visits: Visit[];
}

export function VisitList({ visits, ...sheet }: VisitListProps) {
  const t = useTranslations("health");
  const locale = useLocale();
  const router = useRouter();
  // undefined = closed, null = new visit. An ID, not a copy: the sheet reads
  // the current visit, whose photo links a refresh has re-signed.
  const [editing, setEditing] = useState<string | null | undefined>(undefined);

  const removeFile = async (id: string) => {
    await healthFilesApi.remove(sheet.workspaceId, sheet.recipientId, id);
    toast.success(t("photoDeleted"));
    router.refresh();
  };

  return (
    <div className="space-y-4">
      {visits.length === 0 ? (
        <div className="card text-center" data-testid="visit-empty">
          <Stethoscope size={36} aria-hidden="true" className="mx-auto mb-2 text-[var(--color-text-muted)]" />
          <p className="text-base font-semibold text-[var(--color-text)]">{t("visitsEmpty")}</p>
          <p className="mt-1 text-base text-[var(--color-text-muted)]">{t("visitsEmptyHint")}</p>
        </div>
      ) : (
        <ul className="space-y-3" data-testid="visit-list">
          {visits.map((v, i) => (
            <li key={v.id} className="card p-0" data-testid={`visit-card-${i}`}>
              <button
                type="button"
                onClick={() => setEditing(v.id)}
                data-testid={`visit-row-${i}`}
                className="flex min-h-[72px] w-full items-start gap-3 rounded-[inherit] p-4 text-left transition-colors hover:bg-[var(--color-surface-hover)]"
              >
                <span className="min-w-0 flex-1 wrap-anywhere">
                  <span className="block text-base text-[var(--color-text-muted)]">{formatVisitDay(v.visited_on, locale)}</span>
                  <span className="block font-heading text-lg font-semibold text-[var(--color-text)]">
                    {v.reason}
                  </span>
                  {v.doctor && <span className="block text-base text-[var(--color-text-muted)]">{v.doctor}</span>}
                  {v.result && (
                    <span className="mt-2 block text-base text-[var(--color-text)]">
                      <span className="block font-semibold">{t("visitResult")}</span>
                      {v.result}
                    </span>
                  )}
                  {v.advice && (
                    <span className="mt-2 block text-base text-[var(--color-text)]">
                      <span className="block font-semibold">{t("visitAdvice")}</span>
                      {v.advice}
                    </span>
                  )}
                  {v.next_visit_on && (
                    <span className="mt-2 block text-base text-[var(--color-text-muted)]">
                      {t("visitNextOn", { date: formatVisitDay(v.next_visit_on, locale) })}
                    </span>
                  )}
                </span>
                <ChevronRight size={20} aria-hidden="true" className="mt-1 shrink-0 text-[var(--color-text-muted)]" />
              </button>
              {v.files.length > 0 && (
                <div className="px-4 pb-4">
                  <HealthPhotos
                    files={v.files}
                    limit={VISIT_LIMITS.photos}
                    editable={false}
                    onRemoveSaved={removeFile}
                    idPrefix={`visit-${i}`}
                  />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <p className="flex items-start gap-2 text-base text-[var(--color-text-muted)]">
        <Lock size={20} aria-hidden="true" className="mt-0.5 shrink-0" />
        {t("visitsOwnerOnly")}
      </p>
      <button type="button" onClick={() => setEditing(null)} data-testid="visit-add" className="btn-base btn-primary touch-target w-full text-base">
        <Plus size={20} aria-hidden="true" />
        {t("visitAdd")}
      </button>

      <VisitSheet
        {...sheet}
        open={editing !== undefined}
        visit={editing ? visits.find((v) => v.id === editing) : undefined}
        onSaved={setEditing}
        onClose={() => setEditing(undefined)}
      />
    </div>
  );
}
