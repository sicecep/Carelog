"use client";

// Catatan vaksin (docs/design/health-records.md §4.1 and §5, mockups 7 and
// 21). Only the name and the date are required; the date may be
// known to the day, the month or only the year. The consent step comes first
// when adding while consent is missing. Editing adds a confirmed delete.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Check, CircleAlert, Loader2, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { APIError } from "@/lib/api-client";
import { DATE_PRECISIONS, type DatePrecision } from "@/lib/constants.generated";
import { apiErrorField, HEALTH_LIMITS, healthApi, partialDatePrecision, type Vaccination } from "@/lib/health";
import { healthFilesApi, mergeFiles, PHOTO_LIMITS, type HealthFile } from "@/lib/health-files";
import { BottomSheet } from "./BottomSheet";
import { HealthConsent } from "./HealthConsent";
import { HealthPhotos, usePendingPhotos } from "./HealthPhotos";
import { CHIP, CHIP_ON } from "./sheet-fields";

export const VACCINE_SUGGESTIONS = ["BCG", "Polio", "DPT", "MR", "PCV", "Influenza", "Hepatitis B", "COVID-19"] as const;
// How far back the year list goes without a birth date.
const YEARS_BACK = 100;
const MONTHS = 12;

export interface VaccineSheetProps {
  open: boolean;
  onClose: () => void;
  workspaceId: string;
  recipientId: string;
  recipientName: string;
  /** YYYY-MM-DD; the earliest date offered. */
  birthDate?: string;
  /** The workspace's today, YYYY-MM-DD; the latest date offered. */
  today: string;
  /** Set when editing; the list's current copy, so photo links stay fresh. */
  vaccination?: Vaccination;
  /** A new record was saved but the sheet stays open (photos left to retry). */
  onSaved?: (id: string) => void;
  consentRequired: boolean;
}

type Step = "consent" | "form" | "delete" | "discard";
type FieldErrors = Partial<Record<"vaccine_name" | "given_on" | "dose_label" | "place" | "note", string>>;

export function VaccineSheet(props: VaccineSheetProps) {
  if (!props.open) return null;
  return <VaccineForm {...props} />;
}

function initialDate(v?: Vaccination) {
  if (!v) return { precision: "day" as DatePrecision, date: "", month: "", year: "" };
  const precision = partialDatePrecision(v.given_on);
  const [year, month = ""] = v.given_on.split("-");
  return { precision, date: precision === "day" ? v.given_on : "", month: precision === "month" ? month : "", year };
}

function VaccineForm({
  onClose,
  onSaved,
  workspaceId,
  recipientId,
  recipientName,
  birthDate,
  today,
  vaccination: current,
  consentRequired,
}: VaccineSheetProps) {
  const t = useTranslations("health");
  const locale = useLocale();
  const router = useRouter();
  // The record as last saved here, after a save whose photos did not all
  // upload: the sheet stays open as an edit, and "Coba lagi" retries them.
  // Its fields are the baseline for "changed"; photos come from the list's
  // current copy, whose links a refresh re-signs.
  const [saved, setSaved] = useState<Vaccination | undefined>();
  const vaccination = saved ?? current;
  const photos = usePendingPhotos(workspaceId, recipientId);
  const [uploaded, setUploaded] = useState<HealthFile[]>([]);
  const [deleted, setDeleted] = useState<string[]>([]);
  const files = mergeFiles((current ?? saved)?.files ?? [], uploaded, deleted);
  const start = initialDate(current);
  const [name, setName] = useState(vaccination?.vaccine_name ?? "");
  const [precision, setPrecision] = useState<DatePrecision>(start.precision);
  const [date, setDate] = useState(start.date);
  const [month, setMonth] = useState(start.month);
  const [year, setYear] = useState(start.year);
  const [dose, setDose] = useState(vaccination?.dose_label ?? "");
  const [place, setPlace] = useState(vaccination?.place ?? "");
  const [note, setNote] = useState(vaccination?.note ?? "");
  // Adding asks for consent up front. Editing opens the form so a delete
  // never needs consent (the API allows it without); a save that does need
  // it comes back as health_consent_required and lands on the consent step.
  const [step, setStep] = useState<Step>(consentRequired && !vaccination ? "consent" : "form");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [consentError, setConsentError] = useState<string | null>(null);

  const thisYear = Number(today.slice(0, 4));
  const firstYear = birthDate ? Number(birthDate.slice(0, 4)) : thisYear - YEARS_BACK;
  const years = Array.from({ length: thisYear - firstYear + 1 }, (_, i) => String(thisYear - i));
  const monthName = (m: number) =>
    new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "id-ID", { month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2000, m, 1)));

  const givenOn = precision === "day" ? date : precision === "month" ? (year && month ? `${year}-${month}` : "") : year;
  const hasInput = Boolean(name.trim() || givenOn || dose.trim() || place.trim() || note.trim());
  const isChanged = vaccination
    ? name !== vaccination.vaccine_name || givenOn !== vaccination.given_on || dose !== vaccination.dose_label ||
      place !== vaccination.place || note !== vaccination.note || photos.pending.length > 0
    : hasInput || photos.pending.length > 0;
  const title = vaccination ? t("vaccineEditTitle") : t("vaccineTitle");

  const done = (message: string) => {
    onClose();
    toast.success(message);
    router.refresh();
  };

  const accept = async () => {
    setBusy(true);
    setConsentError(null);
    try {
      await healthApi.acceptConsent(workspaceId, recipientId);
      setStep("form");
      router.refresh();
    } catch {
      setConsentError(t("consentFailed"));
    } finally {
      setBusy(false);
    }
  };

  const validate = (): FieldErrors => {
    const found: FieldErrors = {};
    if (!name.trim()) found.vaccine_name = t("fieldError.required");
    if (!givenOn) found.given_on = t("vaccineDateRequired");
    else if (precision === "day" && date > today) found.given_on = t("vaccineDateFuture");
    else if (precision === "day" && birthDate && date < birthDate) found.given_on = t("vaccineDateBeforeBirth");
    return found;
  };

  const save = async () => {
    const found = validate();
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) {
      document.getElementById(first === "vaccine_name" ? "vaccine-name" : "vaccine-date-group")?.focus();
      return;
    }
    setBusy(true);
    setFailed(null);
    const input = { vaccine_name: name.trim(), given_on: givenOn, dose_label: dose.trim(), place: place.trim(), note: note.trim() };
    try {
      const res = vaccination
        ? await healthApi.updateVaccination(workspaceId, recipientId, vaccination.id, input)
        : await healthApi.addVaccination(workspaceId, recipientId, input);
      const stored = res.data;
      if (stored && photos.pending.length > 0) {
        setSaved({ ...stored, ...input });
        if ((await uploadPending(stored.id)) > 0) {
          // The record is saved; the sheet stays open on the failed photos.
          onSaved?.(stored.id);
          router.refresh();
          return;
        }
      }
      done(t("vaccineSaved"));
    } catch (err) {
      if (err instanceof APIError && err.code === "health_consent_required") {
        setStep("consent");
      } else if (err instanceof APIError && err.code === "validation_error") {
        const field = apiErrorField(err.message);
        if (field === "given_on") setErrors({ given_on: t("vaccineDateInvalid") });
        else if (field === "vaccinations") setFailed(t("vaccineLimit", { max: HEALTH_LIMITS.vaccinations }));
        else if (field && field in input) setErrors({ [field]: t("fieldError.invalid") });
        else setFailed(t("saveFailedBody"));
      } else {
        setFailed(t("saveFailedBody"));
      }
    } finally {
      setBusy(false);
    }
  };

  const uploadPending = (vaccinationId: string) =>
    photos.uploadAll({ vaccinationId }, (file) => setUploaded((prev) => [...prev, file]));

  const pick = (list: FileList) => {
    photos.add(list, PHOTO_LIMITS.vaccination - files.length - photos.pending.length);
    // A saved record takes photos at once; a new one waits for "Simpan".
    if (vaccination) void uploadPending(vaccination.id).then(() => router.refresh());
  };

  const removeSaved = async (id: string) => {
    await healthFilesApi.remove(workspaceId, recipientId, id);
    setDeleted((prev) => [...prev, id]);
    toast.success(t("photoDeleted"));
    router.refresh();
  };

  const remove = async () => {
    if (!vaccination) return;
    setBusy(true);
    setFailed(null);
    try {
      await healthApi.deleteVaccination(workspaceId, recipientId, vaccination.id);
      done(t("vaccineDeleted"));
    } catch {
      setStep("form");
      setFailed(t("deleteFailed"));
    } finally {
      setBusy(false);
    }
  };

  const requestClose = () => {
    if (busy) return;
    if (step === "delete" || step === "discard") return setStep("form");
    if ((step === "form" || step === "consent") && isChanged) return setStep("discard");
    onClose();
  };

  if (step === "consent") {
    return (
      <BottomSheet open onClose={requestClose} preventDismiss={isChanged} title={title} subtitle={recipientName} closeLabel={t("close")}>
        <HealthConsent recipientName={recipientName} onAccept={() => void accept()} busy={busy} error={consentError} />
      </BottomSheet>
    );
  }

  if (step === "delete" || step === "discard") {
    const del = step === "delete";
    return (
      <BottomSheet
        open
        onClose={() => setStep("form")}
        title={del ? t("vaccineDeleteTitle", { name: vaccination?.vaccine_name ?? "" }) : t("discardTitle")}
        closeLabel={t("close")}
        footer={
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              autoFocus
              onClick={() => setStep("form")}
              data-testid={del ? "vaccine-delete-cancel" : "vaccine-discard-keep"}
              className="btn-base btn-primary touch-target text-base leading-tight"
            >
              {del ? t("cancel") : t("discardKeep")}
            </button>
            <button
              type="button"
              onClick={() => (del ? void remove() : onClose())}
              disabled={busy}
              aria-busy={busy}
              data-testid={del ? "vaccine-delete-confirm" : "vaccine-discard-confirm"}
              className="btn-base btn-danger touch-target text-base"
            >
              {busy && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
              {del ? t("delete") : t("discard")}
            </button>
          </div>
        }
      >
        <p className="pb-1 text-base text-[var(--color-text-muted)]">{del ? t("vaccineDeleteBody") : t("discardBody")}</p>
      </BottomSheet>
    );
  }

  const chip = (key: string, label: string, on: boolean, onClick: () => void, testId: string) => (
    <button
      key={key}
      type="button"
      aria-pressed={on}
      onClick={onClick}
      data-testid={testId}
      className={cn(CHIP, "w-auto", on && CHIP_ON)}
    >
      {on && <Check size={18} aria-hidden="true" />}
      {label}
    </button>
  );
  const errorClass = (field: keyof FieldErrors) => errors[field] && "border-[var(--color-error)] focus:border-[var(--color-error)]";
  const errorLine = (field: keyof FieldErrors) =>
    errors[field] && (
      <p id={`vaccine-${field}-error`} className="mt-1.5 text-base text-[var(--color-error-ink)]">
        {errors[field]}
      </p>
    );

  return (
    <BottomSheet
      open
      onClose={requestClose}
      preventDismiss={isChanged}
      title={title}
      subtitle={recipientName}
      closeLabel={t("close")}
      footer={
        <button
          type="button"
          onClick={() => void save()}
          disabled={busy}
          aria-busy={busy}
          data-testid="vaccine-save"
          className="btn-base btn-primary touch-target w-full text-base"
        >
          {busy && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
          {t("vaccineSave")}
        </button>
      }
    >
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        className="space-y-5 pb-1"
        data-testid="vaccine-sheet"
      >
        {failed && (
          <p role="alert" className="flex gap-2 rounded-md bg-[var(--color-error-soft)] px-4 py-3 text-base text-[var(--color-error-ink)]">
            <CircleAlert size={22} aria-hidden="true" className="mt-0.5 shrink-0" />
            {failed}
          </p>
        )}

        <div>
          <label htmlFor="vaccine-name" className="mb-2 block text-base font-semibold text-[var(--color-text)]">
            {t("vaccineName")}
          </label>
          <input
            id="vaccine-name"
            value={name}
            maxLength={HEALTH_LIMITS.name}
            onChange={(e) => setName(e.target.value)}
            aria-invalid={!!errors.vaccine_name}
            aria-describedby={errors.vaccine_name ? "vaccine-vaccine_name-error" : undefined}
            className={cn("input-base w-full", errorClass("vaccine_name"))}
          />
          {errorLine("vaccine_name")}
          <div className="mt-3 flex flex-wrap gap-2" role="group" aria-label={t("vaccineSuggestions")}>
            {VACCINE_SUGGESTIONS.map((s) => chip(s, s, name.trim() === s, () => setName(s), `vaccine-suggest-${s}`))}
          </div>
        </div>

        <fieldset
          id="vaccine-date-group"
          tabIndex={-1}
          aria-describedby={errors.given_on ? "vaccine-given_on-error" : undefined}
        >
          <legend className="mb-2 text-base font-semibold text-[var(--color-text)]">{t("vaccineWhen")}</legend>
          <div className="flex flex-wrap gap-2">
            {DATE_PRECISIONS.map((p) =>
              chip(p, t(`precision.${p}`), precision === p, () => setPrecision(p), `vaccine-precision-${p}`)
            )}
          </div>
          <div className="mt-3">
            {precision === "day" ? (
              <input
                id="vaccine-date"
                type="date"
                value={date}
                min={birthDate}
                max={today}
                aria-label={t("precision.day")}
                onChange={(e) => setDate(e.target.value)}
                className={cn("input-base w-full", errorClass("given_on"))}
              />
            ) : (
              <div className={cn("grid gap-3", precision === "month" && "grid-cols-2")}>
                {precision === "month" && (
                  <select
                    id="vaccine-month"
                    value={month}
                    aria-label={t("month")}
                    onChange={(e) => setMonth(e.target.value)}
                    className={cn("input-base w-full", errorClass("given_on"))}
                  >
                    <option value="">{t("month")}</option>
                    {Array.from({ length: MONTHS }, (_, m) => (
                      <option key={m} value={String(m + 1).padStart(2, "0")}>
                        {monthName(m)}
                      </option>
                    ))}
                  </select>
                )}
                <select
                  id="vaccine-year"
                  value={year}
                  aria-label={t("year")}
                  onChange={(e) => setYear(e.target.value)}
                  className={cn("input-base w-full", errorClass("given_on"))}
                >
                  <option value="">{t("year")}</option>
                  {years.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
          {errorLine("given_on")}
        </fieldset>

        <OptionalField id="vaccine-dose" label={t("vaccineDose")} value={dose} onChange={setDose} max={HEALTH_LIMITS.doseLabel} placeholder={t("vaccineDoseHint")} error={errors.dose_label} />
        <OptionalField id="vaccine-place" label={t("vaccinePlace")} value={place} onChange={setPlace} max={HEALTH_LIMITS.name} error={errors.place} />
        <div>
          <label htmlFor="vaccine-note" className="mb-2 block text-base font-semibold text-[var(--color-text)]">
            {t("vaccineNote")}
          </label>
          <textarea
            id="vaccine-note"
            rows={2}
            value={note}
            maxLength={HEALTH_LIMITS.vaccineNote}
            placeholder={t("vaccineNoteHint")}
            onChange={(e) => setNote(e.target.value)}
            className="input-base h-auto! w-full resize-none py-3!"
          />
          {errorLine("note")}
        </div>

        <HealthPhotos
          files={files}
          limit={PHOTO_LIMITS.vaccination}
          editable
          pending={photos.pending}
          onPick={pick}
          onRemoveSaved={removeSaved}
          onRemovePending={photos.remove}
          onRetry={vaccination ? () => void uploadPending(vaccination.id).then(() => router.refresh()) : undefined}
          label={t("photosVaccine")}
          addLabel={t("photosVaccineAdd")}
          idPrefix="vaccine"
        />

        {vaccination && (
          <button
            type="button"
            onClick={() => setStep("delete")}
            data-testid="vaccine-delete"
            className="btn-base btn-ghost touch-target w-full text-base text-[var(--color-error-ink)]"
          >
            <Trash2 size={20} aria-hidden="true" />
            {t("vaccineDelete")}
          </button>
        )}
      </form>
    </BottomSheet>
  );
}

function OptionalField({
  id,
  label,
  value,
  onChange,
  max,
  placeholder,
  error,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  max: number;
  placeholder?: string;
  error?: string;
}) {
  return (
    <div>
      <label htmlFor={id} className="mb-2 block text-base font-semibold text-[var(--color-text)]">
        {label}
      </label>
      <input
        id={id}
        value={value}
        maxLength={max}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={!!error}
        className={cn("input-base w-full", error && "border-[var(--color-error)]")}
      />
      {error && <p className="mt-1.5 text-base text-[var(--color-error-ink)]">{error}</p>}
    </div>
  );
}
