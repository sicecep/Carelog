"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Check } from "lucide-react";
import type { IncidentSeverity } from "@/lib/api-client";
import { RecipientAvatar } from "@/components/ui/RecipientAvatar";
import { BottomSheet } from "@/components/ui/BottomSheet";

export interface PickerRow {
  id: string;
  name: string;
  photoUrl?: string;
  href: string;
  /** "3 catatan hari ini", "1 insiden terbuka" or "belum ada catatan". */
  status: string;
  /** Severity of the worst open incident, for the dot on the avatar. */
  severity?: IncidentSeverity;
}

const SEVERITY_DOT: Record<IncidentSeverity, string> = {
  low: "bg-[var(--color-sev-low)]",
  medium: "bg-[var(--color-sev-medium)]",
  high: "bg-[var(--color-sev-high)]",
  emergency: "bg-[var(--color-sev-emergency)]",
};

/**
 * "Lainnya (n)" on the owner Hari Ini (spec §3): a pill that opens the
 * "Pilih penerima" sheet, one 72px row per active recipient with today's
 * status. The current one has the accent-soft fill and a check.
 */
export function RecipientPicker({
  label,
  title,
  subtitle,
  rows,
  selectedId,
}: {
  label: string;
  title: string;
  subtitle: string;
  rows: PickerRow[];
  selectedId: string;
}) {
  const tCommon = useTranslations("common");
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        data-testid="owner-recipient-more"
        className="inline-flex min-h-11 items-center rounded-full bg-[var(--color-surface)] px-4 text-base font-medium text-[var(--color-text)] shadow-[var(--shadow-xs)]"
      >
        {label}
      </button>
      <BottomSheet open={open} onClose={() => setOpen(false)} title={title} closeLabel={tCommon("close")}>
        <p className="-mt-2 mb-3 text-base text-[var(--color-text-muted)]">{subtitle}</p>
        <ul className="space-y-1">
          {rows.map((row) => {
            const on = row.id === selectedId;
            return (
              <li key={row.id}>
                <Link
                  href={row.href}
                  onClick={() => setOpen(false)}
                  aria-current={on ? "true" : undefined}
                  className={`flex min-h-18 items-center gap-3 rounded-lg px-3 py-2 ${
                    on ? "bg-[var(--color-accent-soft)]" : "hover:bg-[var(--color-surface-hover)]"
                  }`}
                >
                  <span className="relative shrink-0">
                    <RecipientAvatar
                      name={row.name}
                      photoUrl={row.photoUrl}
                      className="h-12 w-12 rounded-md"
                      initialClassName="bg-linear-to-br from-[var(--color-highlight-soft)] to-[var(--color-highlight)] font-heading text-lg font-bold text-[var(--color-highlight-ink)]"
                    />
                    {row.severity && (
                      <span
                        aria-hidden="true"
                        className={`absolute -top-1 -right-1 h-3.5 w-3.5 rounded-full border-2 border-[var(--color-surface)] ${SEVERITY_DOT[row.severity]}`}
                      />
                    )}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-base font-semibold wrap-anywhere text-[var(--color-text)]">{row.name}</span>
                    <span className="block text-base text-[var(--color-text-muted)]">{row.status}</span>
                  </span>
                  {on && <Check size={22} aria-hidden="true" className="shrink-0 text-[var(--color-accent)]" />}
                </Link>
              </li>
            );
          })}
        </ul>
      </BottomSheet>
    </>
  );
}
