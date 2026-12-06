"use client";

// Client component (sheets hold open/close state). All
// data arrives as props from the server page.

import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { ClipboardList, Pencil } from "lucide-react";
import { CARE_TYPES, GENDERS, MODULES, RECIPIENT_MEASUREMENTS, type CareType, type Gender, type Module } from "@/lib/constants.generated";
import { type Recipient } from "@/lib/api-client";
import { SummarySheet } from "@/components/ui/SummarySheet";
import { EditRecipientSheet } from "@/components/ui/EditRecipientSheet";
import { categoryStyle } from "@/components/ui/CategoryIcon";
import { ageFrom } from "@/lib/recipient-details";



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

  const name = recipient.full_name.trim() || recipient.display_name?.trim() || "";
  const initial = name.charAt(0).toUpperCase();
  const careType = isCareType(recipient.care_type) ? recipient.care_type : null;
  const modules = (recipient.enabled_modules ?? []).filter(isModule);

  // The number and date formats are pinned to the app locale so server and
  // browser render the same text ("52,5 kg", "12 Mar 2023" in Indonesian).
  const intlLocale = locale === "id" ? "id-ID" : "en-GB";
  const numberFormat = new Intl.NumberFormat(intlLocale, { maximumFractionDigits: 2 });
  const age = ageFrom(recipient.date_of_birth, today);
  const subtitle = [
    careType ? tRecipients(`careTypes.${careType}`) : null,
    age ? tDetails(age.unit === "months" ? "ageMonths" : "ageYears", { count: age.count }) : null,
  ]
    .filter(Boolean)
    .join(" · ");

  // Facts grid (spec §3): birth date, gender, weight, height; empty ones skipped.
  const birth = recipient.date_of_birth?.slice(0, 10);
  const facts = [
    birth
      ? {
          label: tDetails("dateOfBirth"),
          value: new Intl.DateTimeFormat(intlLocale, { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(
            new Date(`${birth}T00:00:00Z`)
          ),
        }
      : null,
    recipient.gender && isGender(recipient.gender)
      ? { label: tDetails("gender"), value: tDetails(`genders.${recipient.gender}`) }
      : null,
    recipient.weight_kg != null
      ? { label: tDetails("weight"), value: `${numberFormat.format(recipient.weight_kg)} ${RECIPIENT_MEASUREMENTS.weight_kg.unit}` }
      : null,
    recipient.height_cm != null
      ? { label: tDetails("height"), value: `${numberFormat.format(recipient.height_cm)} ${RECIPIENT_MEASUREMENTS.height_cm.unit}` }
      : null,
  ].filter((f): f is { label: string; value: string } => f !== null);

  return (
    <section className="card" data-testid="profile-card">
      <div className="flex items-center gap-4">
        {recipient.photo_url ? (
          // Owner-uploaded photo on the media host; not optimised by next/image.
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={recipient.photo_url}
            alt=""
            data-testid="profile-photo"
            className="h-16 w-16 shrink-0 rounded-full object-cover"
          />
        ) : (
          <span
            aria-hidden="true"
            className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-linear-to-br from-[var(--color-highlight-soft)] to-[var(--color-highlight)] font-heading text-2xl font-bold text-[var(--color-highlight-ink)]"
          >
            {initial}
          </span>
        )}
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold wrap-anywhere text-[var(--color-text)]">{name}</h1>
          {subtitle && <p className="text-base text-[var(--color-text-muted)]">{subtitle}</p>}
        </div>
      </div>

      {facts.length > 0 && (
        <dl aria-label={tDetails("detailsLabel")} className="mt-4 grid grid-cols-2 gap-2.5">
          {facts.map((f) => (
            <div key={f.label} className="rounded-md bg-[var(--color-bg)] px-3 py-2">
              <dt className="text-base text-[var(--color-text-muted)]">{f.label}</dt>
              <dd className="font-semibold wrap-anywhere text-[var(--color-text)]">{f.value}</dd>
            </div>
          ))}
        </dl>
      )}

      {modules.length > 0 && (
        <div className="mt-4">
          <p className="text-base font-semibold text-[var(--color-text-muted)]">{tRecipients("modulesHeading")}</p>
          <ul className="mt-1.5 flex flex-wrap gap-1.5">
            {modules.map((module) => {
              const style = categoryStyle(module);
              return (
                <li key={module} className={`rounded-full px-2.5 text-base font-medium ${style.soft} ${style.ink}`}>
                  {tOnboarding(`modules.${module}`)}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {/* Own row, not beside the name: at 360px a button there squeezes
          the name down to its first letter. */}
      {editWorkspaceId ? (
        <button
          type="button"
          onClick={() => setEditOpen(true)}
          className="btn-base btn-secondary touch-target mt-4 w-full text-base"
        >
          <Pencil size={20} aria-hidden="true" />
          <span>{tRecipients("editOpen")}</span>
        </button>
      ) : (
        <p className="mt-4 text-base text-[var(--color-text-muted)]">{tRecipients("ownerOnlyEdit")}</p>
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
  recipientName,
  timezone,
}: {
  recipientId: string;
  workspaceId: string;
  modules: Module[];
  label: string;
  recipientName: string;
  /** Workspace IANA zone (the sheet's "today" and after-midnight rule). */
  timezone: string;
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
      {open && (
        <SummarySheet
          open
          onClose={() => setOpen(false)}
          recipientId={recipientId}
          recipientName={recipientName}
          workspaceId={workspaceId}
          modules={modules}
          timezone={timezone}
          onLogged={handleLogged}
        />
      )}
    </>
  );
}
