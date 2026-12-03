"use client";

// Client component; see the note in dashboard/recipients-section.tsx. All
// data arrives as props from the server page.

import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { Baby, UserRound, UsersRound, Heart, ClipboardList, Pencil } from "lucide-react";
import { CARE_TYPES, GENDERS, MODULES, RECIPIENT_MEASUREMENTS, type CareType, type Gender, type Module } from "@/lib/constants.generated";
import { type Recipient } from "@/lib/api-client";
import { SummarySheet } from "@/components/ui/SummarySheet";
import { EditRecipientSheet } from "@/components/ui/EditRecipientSheet";
import { ageFrom } from "@/lib/recipient-details";


const careTypeIcons = {
  infant: Baby,
  child: UserRound,
  elderly: UsersRound,
  patient: Heart,
};

function isCareType(value: string): value is CareType {
  return (CARE_TYPES as readonly string[]).includes(value);
}

function isGender(value: string): value is Gender {
  return (GENDERS as readonly string[]).includes(value);
}

function isModule(value: string): value is Module {
  return (MODULES as readonly string[]).includes(value);
}


interface DetailHeaderProps {
  recipient: Recipient;
  /** YYYY-MM-DD in the workspace timezone, for the age. */
  today: string;
  /**
   * Set for owners only: shows "Ubah profil" and its sheet. Profile edits
   * are owner-only (AUTH-004), and the API enforces it too.
   */
  editWorkspaceId?: string;
}

export function DetailHeader({ recipient, today, editWorkspaceId }: DetailHeaderProps) {
  const tRecipients = useTranslations("recipients");
  const tOnboarding = useTranslations("onboarding");
  const tDetails = useTranslations("recipientDetails");
  const locale = useLocale();
  const router = useRouter();
  const [editOpen, setEditOpen] = useState(false);

  const name = recipient.display_name?.trim() || recipient.full_name;
  const initial = name.trim().charAt(0).toUpperCase();
  const careType = isCareType(recipient.care_type) ? recipient.care_type : null;
  const CareIcon = careType ? careTypeIcons[careType] : null;
  const modules = (recipient.enabled_modules ?? []).filter(isModule);

  // Optional profile details, in reading order; empty ones are skipped.
  // The number format is pinned to the app locale so server and browser
  // render the same text ("52,5 kg" in Indonesian).
  const numberFormat = new Intl.NumberFormat(locale === "id" ? "id-ID" : "en-GB", { maximumFractionDigits: 2 });
  const age = ageFrom(recipient.date_of_birth, today);
  const details = [
    recipient.gender && isGender(recipient.gender) ? tDetails(`genders.${recipient.gender}`) : null,
    age ? tDetails(age.unit === "months" ? "ageMonths" : "ageYears", { count: age.count }) : null,
    recipient.weight_kg != null
      ? `${numberFormat.format(recipient.weight_kg)} ${RECIPIENT_MEASUREMENTS.weight_kg.unit}`
      : null,
    recipient.height_cm != null
      ? `${numberFormat.format(recipient.height_cm)} ${RECIPIENT_MEASUREMENTS.height_cm.unit}`
      : null,
  ].filter((d): d is string => d !== null);

  return (
    <section className="card">
      <div className="flex items-start gap-5">
        <span
          aria-hidden="true"
          className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent-soft)] text-2xl font-semibold text-[var(--color-accent-ink)]"
        >
          {initial}
        </span>

        <div className="min-w-0 flex-1">
          <h1 className="truncate text-2xl font-medium text-[var(--color-text)]">{name}</h1>
          {careType && CareIcon && (
            <p className="mt-1 flex items-center gap-1.5 text-base text-[var(--color-text-muted)]">
              <CareIcon size={20} strokeWidth={1.75} aria-hidden="true" />
              <span>{tRecipients(`careTypes.${careType}`)}</span>
            </p>
          )}
          {details.length > 0 && (
            <ul
              aria-label={tDetails("detailsLabel")}
              className="mt-1 flex flex-wrap gap-x-2 text-base text-[var(--color-text-muted)]"
            >
              {/* Separator trails each item, so a wrapped line never
                  starts with a dangling "·". */}
              {details.map((d, i) => (
                <li key={d} className="whitespace-nowrap">
                  {d}
                  {i < details.length - 1 && <span aria-hidden="true" className="ml-2">·</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* Own row, not beside the name: at 360px a button there squeezes
          the name down to its first letter. */}
      {editWorkspaceId && (
        <button
          type="button"
          onClick={() => setEditOpen(true)}
          className="btn-base btn-secondary touch-target mt-4 gap-1.5 px-3 text-sm"
        >
          <Pencil size={18} aria-hidden="true" />
          <span>{tRecipients("editOpen")}</span>
        </button>
      )}

      {modules.length > 0 && (
        <ul className="mt-5 flex flex-wrap gap-2">
          {modules.map((module) => (
            <li
              key={module}
              className="rounded-full bg-[var(--color-accent-soft)] px-3 py-1 text-sm text-[var(--color-accent-ink)]"
            >
              {tOnboarding(`modules.${module}`)}
            </li>
          ))}
        </ul>
      )}

      {editWorkspaceId && (
        <EditRecipientSheet
          open={editOpen}
          onClose={() => setEditOpen(false)}
          recipient={recipient}
          workspaceId={editWorkspaceId}
          // The page is a Server Component: refresh re-reads the new name.
          onUpdated={() => router.refresh()}
        />
      )}
    </section>
  );
}

// DaySummaryTrigger opens the CGR-007 day-end count summary: "Lupa mencatat?
// Isi ringkasan akhir hari" under the timeline, or "Isi ringkasan akhir
// hari" in the empty state. Rendered only for writers (owner/caregiver); a
// viewer's button would be a dead control — the API 403s them.
export function DaySummaryTrigger({
  recipientId,
  workspaceId,
  modules,
  label,
}: {
  recipientId: string;
  workspaceId: string;
  modules: Module[];
  label: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);

  const handleLogged = useCallback(() => {
    router.refresh();
  }, [router]);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        data-testid="day-summary-trigger"
        className="btn-base btn-ghost touch-target w-full text-base font-semibold text-[var(--color-accent)]"
      >
        <ClipboardList size={20} aria-hidden="true" />
        <span>{label}</span>
      </button>
      <SummarySheet
        open={open}
        onClose={() => setOpen(false)}
        recipientId={recipientId}
        workspaceId={workspaceId}
        modules={modules}
        onLogged={handleLogged}
      />
    </>
  );
}
