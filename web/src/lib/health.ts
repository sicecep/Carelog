// Health records client (PRD §6.12, RFC §21.5). Every call goes to
// /api/v1/recipients/{id}/health/... with the workspace header, in the same
// argument order as recipientApi: (workspaceId, recipientId, …, extraHeaders?).

import { api } from "./api-client";
import type { AllergyStatus, BloodType, DatePrecision, Rhesus } from "./constants.generated";
import type { MedicationSummary } from "./medication";
import type { HealthFile } from "./health-files";
import type { VisitSummary } from "./visits";

export interface Allergy {
  name: string;
  reaction: string;
}

export interface DoctorContact {
  name: string;
  place: string;
  phone: string;
}

export interface EmergencyContact {
  name: string;
  relation: string;
  phone: string;
}

export interface Insurance {
  bpjs_number: string;
  other_name: string;
  other_number: string;
}

export interface HealthCard {
  allergy_status: AllergyStatus;
  allergies: Allergy[];
  conditions: string[];
  /** "" = not filled in. */
  blood_type: BloodType | "";
  rhesus: Rhesus | "";
  doctor: DoctorContact;
  contacts: EmergencyContact[];
  insurance: Insurance;
  other_notes: string;
}

export interface StoredHealthCard extends HealthCard {
  /** For display ("Diperbarui …"). */
  updated_at: string;
  /**
   * Opaque. Send it back unchanged as expected_version; never rebuild it from
   * updated_at, which would lose the microseconds and turn every save into a
   * 409 health_card_changed.
   */
  version: string;
  /**
   * Set on a plan without health records (Free): only allergy_status,
   * allergies and contacts carry data; a save changes only those.
   */
  locked?: boolean;
}

export interface OwnerContact {
  name: string;
  phone: string;
}

export interface HealthOverview {
  consent_required: boolean;
  card_updated_at: string | null;
  allergy_status: AllergyStatus;
  allergies: Allergy[];
  vaccination_count: number;
  medication: MedicationSummary;
  /**
   * The plan has no health records (Free): counts, medication and visits are
   * empty, and only allergies and contacts can be read or saved.
   */
  health_records_locked: boolean;
  /** Owner only; null for caregivers. */
  visits: VisitSummary | null;
  /** Caregivers only, and only when the owner has a phone. */
  owner: OwnerContact | null;
}

export interface VaccinationInput {
  vaccine_name: string;
  /** "2026", "2026-03" or "2026-03-14". */
  given_on: string;
  dose_label: string;
  place: string;
  note: string;
}

export interface Vaccination extends VaccinationInput {
  id: string;
  /** Photos of the KIA book, signed; caregivers see them too. */
  files: HealthFile[];
}

export const EMPTY_HEALTH_CARD: HealthCard = {
  allergy_status: "unknown",
  allergies: [],
  conditions: [],
  blood_type: "",
  rhesus: "",
  doctor: { name: "", place: "", phone: "" },
  contacts: [],
  insurance: { bpjs_number: "", other_name: "", other_number: "" },
  other_notes: "",
};

const base = (recipientId: string) => `/api/v1/recipients/${recipientId}/health`;
const headers = (workspaceId: string, extra?: Record<string, string>) => ({
  ...extra,
  "X-Workspace-ID": workspaceId,
});

export const healthApi = {
  overview: (workspaceId: string, recipientId: string, extraHeaders?: Record<string, string>) =>
    api.get<HealthOverview>(base(recipientId), headers(workspaceId, extraHeaders)),

  acceptConsent: (workspaceId: string, recipientId: string) =>
    api.post<null>(`${base(recipientId)}/consent`, {}, headers(workspaceId)),

  /** data is null until the first save. */
  card: (workspaceId: string, recipientId: string, extraHeaders?: Record<string, string>) =>
    api.get<StoredHealthCard>(`${base(recipientId)}/card`, headers(workspaceId, extraHeaders)),

  /** expectedVersion: the loaded card's `version`, or null for the first save. */
  /** partial: the sheet edited a locked card; only allergies and contacts are saved. */
  saveCard: (workspaceId: string, recipientId: string, card: HealthCard, expectedVersion: string | null, partial = false) =>
    api.put<StoredHealthCard>(
      `${base(recipientId)}/card`,
      { ...card, expected_version: expectedVersion, partial },
      headers(workspaceId)
    ),

  vaccinations: (workspaceId: string, recipientId: string, extraHeaders?: Record<string, string>) =>
    api.get<Vaccination[]>(`${base(recipientId)}/vaccinations`, headers(workspaceId, extraHeaders)),

  addVaccination: (workspaceId: string, recipientId: string, input: VaccinationInput) =>
    api.post<Vaccination>(`${base(recipientId)}/vaccinations`, input, headers(workspaceId)),

  /** Edits send the full record. */
  updateVaccination: (workspaceId: string, recipientId: string, id: string, input: VaccinationInput) =>
    api.patch<Vaccination>(`${base(recipientId)}/vaccinations/${id}`, input, headers(workspaceId)),

  deleteVaccination: (workspaceId: string, recipientId: string, id: string) =>
    api.delete<null>(`${base(recipientId)}/vaccinations/${id}`, headers(workspaceId)),
};

/** The precision a partial date string carries. */
export function partialDatePrecision(value: string): DatePrecision {
  if (/^\d{4}$/.test(value)) return "year";
  if (/^\d{4}-\d{2}$/.test(value)) return "month";
  return "day";
}

/**
 * "14 Sep 2026", "Mar 2026" or "2024". Formatted in UTC: the value is a
 * calendar date, so the phone's timezone must not move it to another day.
 */
export function formatPartialDate(value: string, locale: string): string {
  const precision = partialDatePrecision(value);
  if (precision === "year") return value;
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, precision === "month" ? 1 : d));
  return new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "id-ID", {
    day: precision === "day" ? "numeric" : undefined,
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

/** tel: link keeping digits and a leading +. "(031) 123-4567" → "tel:0311234567". */
export function telHref(phone: string): string {
  const trimmed = phone.trim();
  const plus = trimmed.startsWith("+") ? "+" : "";
  return `tel:${plus}${trimmed.replace(/\D/g, "")}`;
}

/** Last 4 characters behind dots; fully hidden when 4 or fewer. */
export function maskNumber(value: string): string {
  const v = value.trim();
  if (v.length <= 4) return "••••";
  return `•••• ${v.slice(-4)}`;
}

// Limits mirrored from internal/domain/health.go. The API is the authority;
// these keep the form from offering what it would refuse.
export const HEALTH_LIMITS = {
  allergies: 20,
  conditions: 20,
  contacts: 3,
  name: 100,
  reaction: 200,
  otherNotes: 1000,
  vaccinations: 200,
  doseLabel: 50,
  vaccineNote: 500,
} as const;

// Same rule as the API: digits with the usual separators, at least 3 digits.
const PHONE_PATTERN = /^\+?[0-9(][0-9 ().-]{1,19}$/;
const MIN_PHONE_DIGITS = 3;

export function isValidPhone(value: string): boolean {
  const v = value.trim();
  return PHONE_PATTERN.test(v) && v.replace(/\D/g, "").length >= MIN_PHONE_DIGITS;
}

export type HealthFieldError = "required" | "phone" | "needAllergy" | "invalid";

/**
 * Field errors for a card draft, keyed by path: "allergies", "allergies.0.name",
 * "contacts.1.phone", "doctor.phone". Fully empty rows are ignored, as the API
 * drops them.
 */
export function validateHealthCardDraft(card: HealthCard): Record<string, HealthFieldError> {
  const errors: Record<string, HealthFieldError> = {};
  const named = card.allergies.filter((a) => a.name.trim());
  if (card.allergy_status === "listed") {
    card.allergies.forEach((a, i) => {
      if (!a.name.trim() && a.reaction.trim()) errors[`allergies.${i}.name`] = "required";
    });
    if (named.length === 0 && !Object.keys(errors).length) errors.allergies = "needAllergy";
  }
  card.contacts.forEach((c, i) => {
    if (!c.name.trim() && !c.relation.trim() && !c.phone.trim()) return;
    if (!c.name.trim()) errors[`contacts.${i}.name`] = "required";
    if (!c.phone.trim()) errors[`contacts.${i}.phone`] = "required";
    else if (!isValidPhone(c.phone)) errors[`contacts.${i}.phone`] = "phone";
  });
  if (card.doctor.phone.trim() && !isValidPhone(card.doctor.phone)) errors["doctor.phone"] = "phone";
  return errors;
}

/** The draft as the API should store it: allergies only when listed. */
export function cardForSave(card: HealthCard): HealthCard {
  return {
    ...card,
    allergies: card.allergy_status === "listed" ? card.allergies : [],
    rhesus: card.blood_type ? card.rhesus : "",
  };
}

/** "allergies[0].name: required" (API validation message) → "allergies.0.name". */
export function apiErrorField(message: string): string | null {
  const field = message.split(":")[0]?.trim();
  if (!field || /\s/.test(field)) return null;
  return field.replace(/\[(\d+)\]/g, ".$1");
}
