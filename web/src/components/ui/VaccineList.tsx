"use client";

// Riwayat vaksin list (docs/design/health-records.md §4 and §5, mockups 6
// and 21). Owner rows open the edit sheet; caregiver rows are plain text.
// A row with photos shows the first as a thumbnail beside the row, outside
// its button, which opens the viewer (read-only for caregivers).

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ChevronRight, Plus, Syringe } from "lucide-react";
import { formatPartialDate, type Vaccination } from "@/lib/health";
import { PHOTO_LIMITS } from "@/lib/health-files";
import { HealthPhotos } from "./HealthPhotos";
import { VaccineSheet, type VaccineSheetProps } from "./VaccineSheet";

interface VaccineListProps extends Omit<VaccineSheetProps, "open" | "onClose" | "vaccination"> {
  vaccinations: Vaccination[];
  canEdit: boolean;
}

export function VaccineList({ vaccinations, canEdit, ...sheet }: VaccineListProps) {
  const t = useTranslations("health");
  const locale = useLocale();
  // undefined = closed, null = new record.
  // An ID, not a copy: the sheet reads the current record, whose photo links a
  // refresh has re-signed.
  const [editing, setEditing] = useState<string | null | undefined>(undefined);

  return (
    <div className="space-y-4">
      {vaccinations.length === 0 ? (
        <div className="card text-center" data-testid="vaccine-empty">
          <Syringe size={36} aria-hidden="true" className="mx-auto mb-2 text-[var(--color-text-muted)]" />
          <p className="text-base font-semibold text-[var(--color-text)]">{t("vaccinesEmpty")}</p>
          {canEdit && <p className="mt-1 text-base text-[var(--color-text-muted)]">{t("vaccinesEmptyHint")}</p>}
        </div>
      ) : (
        <ul className="card divide-y divide-[var(--color-border)] p-0" data-testid="vaccine-list">
          {vaccinations.map((v, i) => {
            const title = [v.vaccine_name, v.dose_label].filter(Boolean).join(" · ");
            const when = [formatPartialDate(v.given_on, locale), v.place].filter(Boolean).join(" · ");
            const body = (
              <>
                <span
                  aria-hidden="true"
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-[var(--color-info-soft)] text-[var(--color-info-ink)]"
                >
                  <Syringe size={20} />
                </span>
                <span className="min-w-0 flex-1 wrap-anywhere">
                  <span className="block text-base font-semibold text-[var(--color-text)]">{title}</span>
                  <span className="block text-base text-[var(--color-text-muted)]">{when}</span>
                  {v.note && <span className="block text-base text-[var(--color-text-muted)]">{v.note}</span>}
                </span>
              </>
            );
            const thumbs = v.files.length > 0 && (
              <div className="shrink-0 py-3 pr-4">
                <HealthPhotos files={v.files} limit={PHOTO_LIMITS.vaccination} editable={false} idPrefix={`vaccine-${i}`} size="sm" maxThumbs={1} />
              </div>
            );
            return (
              <li key={v.id} className="flex items-center">
                {canEdit ? (
                  <button
                    type="button"
                    onClick={() => setEditing(v.id)}
                    data-testid={`vaccine-row-${i}`}
                    className="flex min-h-[72px] min-w-0 flex-1 items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-[var(--color-surface-hover)]"
                  >
                    {body}
                    {!thumbs && <ChevronRight size={20} aria-hidden="true" className="shrink-0 text-[var(--color-text-muted)]" />}
                  </button>
                ) : (
                  <div data-testid={`vaccine-row-${i}`} className="flex min-h-[72px] min-w-0 flex-1 items-center gap-3 px-4 py-3">
                    {body}
                  </div>
                )}
                {thumbs}
              </li>
            );
          })}
        </ul>
      )}

      {canEdit && (
        <button type="button" onClick={() => setEditing(null)} data-testid="vaccine-add" className="btn-base btn-primary touch-target w-full text-base">
          <Plus size={20} aria-hidden="true" />
          {t("vaccineAdd")}
        </button>
      )}

      <VaccineSheet
        {...sheet}
        open={editing !== undefined}
        vaccination={editing ? vaccinations.find((v) => v.id === editing) : undefined}
        onSaved={setEditing}
        onClose={() => setEditing(undefined)}
      />
    </div>
  );
}
