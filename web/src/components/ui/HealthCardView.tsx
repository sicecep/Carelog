"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Eye, Phone } from "lucide-react";
import { maskNumber, telHref, type HealthCard, type OwnerContact } from "@/lib/health";
import { HealthAllergyBanner } from "./HealthAllergyBanner";
import { HealthLocked } from "./HealthLocked";

interface HealthCardViewProps {
  /** null = no card saved yet. */
  card: HealthCard | null;
  /** ISO time of the last save, for "Diperbarui …". */
  updatedAt?: string;
  /** Incident sheet: allergies, conditions, blood type and contacts only. */
  compact?: boolean;
  /** Set for caregivers when the owner has a phone (PRD §21.3). */
  owner?: OwnerContact | null;
  /** Workspace timezone, so server and phone render the same date. */
  timezone?: string;
  /**
   * The plan has no health records (Free): allergies and contacts only, the
   * other fields replaced by one locked note (compact: left out).
   */
  locked?: boolean;
}

/** Read view of the health card (docs/design/health-records.md §3). */
export function HealthCardView({ card, updatedAt, compact = false, owner, timezone, locked = false }: HealthCardViewProps) {
  const t = useTranslations("health");
  const locale = useLocale();

  const ownerLink = owner ? (
    <a href={telHref(owner.phone)} data-testid="health-owner-call" className="btn-base btn-secondary touch-target w-full text-base">
      <Phone size={20} aria-hidden="true" />
      {t("callOwner", { name: owner.name || t("ownerFallback") })}
    </a>
  ) : null;
  const lockedNote =
    locked && !compact ? (
      <HealthLocked title={t("cardLockedTitle")} body={t("cardLockedBody")} hint={t("lockedHint")} testId="health-card-locked" />
    ) : null;

  if (!card) {
    return (
      <div className="space-y-4" data-testid="health-card-view" data-empty="true">
        <HealthAllergyBanner status="unknown" allergies={[]} />
        <div className="card space-y-3">
          <p className="text-base text-[var(--color-text)]">{t("cardEmpty")}</p>
          {ownerLink}
        </div>
        {lockedNote}
      </div>
    );
  }

  const doctorFilled = !locked && Boolean(card.doctor.name || card.doctor.phone || card.doctor.place);
  const bloodType = card.blood_type
    ? card.rhesus
      ? t("bloodWithRhesus", { type: card.blood_type, rhesus: t(`rhesus.${card.rhesus}`) })
      : card.blood_type
    : "";

  return (
    <div className="space-y-4" data-testid="health-card-view">
      <HealthAllergyBanner status={card.allergy_status} allergies={card.allergies} detailed />

      <section aria-labelledby="health-contacts-heading" className="card p-0">
        <h2 id="health-contacts-heading" className="px-4 pt-4 pb-2 text-base font-semibold text-[var(--color-text)]">
          {t("contactsHeading")}
        </h2>
        {card.contacts.length === 0 && !doctorFilled ? (
          <div className="space-y-3 px-4 pb-4">
            <p className="text-base text-[var(--color-text-muted)]">{t("notFilled")}</p>
            {ownerLink}
          </div>
        ) : (
          <ul className="divide-y divide-[var(--color-border)] border-t border-[var(--color-border)]">
            {card.contacts.map((c, i) => (
              <ContactRow
                key={i}
                name={c.name}
                detail={[c.relation, c.phone].filter(Boolean).join(" · ")}
                phone={c.phone}
                callLabel={t("call")}
                testId={`health-contact-${i}`}
              />
            ))}
            {doctorFilled && (
              <ContactRow
                name={card.doctor.name || t("doctorFallback")}
                detail={[card.doctor.place, card.doctor.phone].filter(Boolean).join(" · ")}
                phone={card.doctor.phone}
                callLabel={t("call")}
                testId="health-contact-doctor"
              />
            )}
            {card.contacts.length === 0 && ownerLink && <li className="px-4 py-3">{ownerLink}</li>}
          </ul>
        )}
      </section>

      {locked ? (
        lockedNote
      ) : (
        <dl className="card space-y-3" data-testid="health-card-details">
          <Field label={t("conditions")} value={card.conditions.join(", ")} empty={t("notFilled")} />
          <Field label={t("bloodType")} value={bloodType} empty={t("notFilled")} />
          {!compact && (
            <>
              <MaskedField label={t("bpjsNumber")} value={card.insurance.bpjs_number} empty={t("notFilled")} show={t("show")} testId="health-bpjs" />
              <MaskedField
                label={card.insurance.other_name ? t("otherInsuranceNamed", { name: card.insurance.other_name }) : t("otherInsurance")}
                value={card.insurance.other_number}
                empty={card.insurance.other_name || t("notFilled")}
                show={t("show")}
                testId="health-other-insurance"
              />
              <Field label={t("otherNotes")} value={card.other_notes} empty={t("notFilled")} multiline />
            </>
          )}
        </dl>
      )}

      {!compact && updatedAt && (
        <p className="text-base text-[var(--color-text-muted)]" data-testid="health-card-updated">
          {t("updatedOn", { date: formatDate(updatedAt, locale, timezone) })}
        </p>
      )}
    </div>
  );
}

function ContactRow({
  name,
  detail,
  phone,
  callLabel,
  testId,
}: {
  name: string;
  detail: string;
  phone: string;
  callLabel: string;
  testId: string;
}) {
  return (
    <li className="flex items-center gap-3 px-4 py-3" data-testid={testId}>
      <span
        aria-hidden="true"
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-[var(--color-success-soft)] text-[var(--color-success-ink)]"
      >
        <Phone size={20} />
      </span>
      <span className="min-w-0 flex-1 wrap-anywhere">
        <span className="block text-base font-semibold text-[var(--color-text)]">{name}</span>
        {detail && <span className="block text-base text-[var(--color-text-muted)]">{detail}</span>}
      </span>
      {phone && (
        <a
          href={telHref(phone)}
          aria-label={`${callLabel} ${name}`}
          className="touch-target inline-flex shrink-0 items-center rounded-full bg-[var(--color-success-soft)] px-4 text-base font-semibold text-[var(--color-success-ink)]"
        >
          {callLabel}
        </a>
      )}
    </li>
  );
}

function Field({ label, value, empty, multiline }: { label: string; value: string; empty: string; multiline?: boolean }) {
  return (
    <div>
      <dt className="text-base text-[var(--color-text-muted)]">{label}</dt>
      <dd
        className={`text-base wrap-anywhere ${value ? "font-semibold text-[var(--color-text)]" : "text-[var(--color-text-muted)]"} ${multiline ? "whitespace-pre-line" : ""}`}
      >
        {value || empty}
      </dd>
    </div>
  );
}

/** Insurance numbers stay masked until "Tampilkan" (§3 row 4). */
function MaskedField({ label, value, empty, show, testId }: { label: string; value: string; empty: string; show: string; testId: string }) {
  const [revealed, setRevealed] = useState(false);
  if (!value) return <Field label={label} value="" empty={empty} />;
  return (
    <div className="flex items-end justify-between gap-3">
      <div className="min-w-0">
        <dt className="text-base text-[var(--color-text-muted)]">{label}</dt>
        <dd className="text-base font-semibold tabular-nums text-[var(--color-text)] wrap-anywhere" data-testid={testId}>
          {revealed ? value : maskNumber(value)}
        </dd>
      </div>
      {!revealed && (
        <button
          type="button"
          onClick={() => setRevealed(true)}
          data-testid={`${testId}-show`}
          className="touch-target inline-flex shrink-0 items-center gap-1.5 px-2 text-base font-semibold text-[var(--color-accent)]"
        >
          <Eye size={18} aria-hidden="true" />
          {show}
        </button>
      )}
    </div>
  );
}

function formatDate(iso: string, locale: string, timeZone = "Asia/Jakarta"): string {
  return new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "id-ID", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone,
  }).format(new Date(iso));
}
