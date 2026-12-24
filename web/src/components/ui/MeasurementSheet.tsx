"use client";

// Tambah berat atau tinggi (docs/design/health-records.md §6, mockup 26).
// Owner only. A date and at least one of weight and height. The consent
// step comes first while consent is missing, as in VaccineSheet.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { CircleAlert, Loader2, Plus } from "lucide-react";
import { cn } from "@/lib/utils";
import { APIError } from "@/lib/api-client";
import { apiErrorField, healthApi } from "@/lib/health";
import { chartsApi, MEASUREMENT_LIMITS } from "@/lib/charts";
import { BottomSheet } from "./BottomSheet";
import { HealthConsent } from "./HealthConsent";

interface MeasurementProps {
  workspaceId: string;
  recipientId: string;
  recipientName: string;
  /** YYYY-MM-DD: the latest date offered. */
  today: string;
  /** YYYY-MM-DD: the earliest date offered. */
  birthDate?: string;
  consentRequired: boolean;
}

/** The owner's "Tambah berat atau tinggi" button and its sheet. */
export function AddMeasurement(props: MeasurementProps) {
  const t = useTranslations("health");
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} data-testid="chart-add-measurement" className="btn-base btn-primary touch-target w-full text-base">
        <Plus size={20} aria-hidden="true" />
        {t("measurementAdd")}
      </button>
      {open && <MeasurementSheet {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

type Field = "measured_on" | "weight_kg" | "height_cm";
type Errors = Partial<Record<Field, string>>;

/** "61,5" or "61.5" → 61.5; "" → null; anything else → NaN. */
function parseNumber(raw: string): number | null {
  const s = raw.trim().replace(",", ".");
  if (s === "") return null;
  return /^\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
}

export function MeasurementSheet({ onClose, workspaceId, recipientId, recipientName, today, birthDate, consentRequired }: MeasurementProps & { onClose: () => void }) {
  const t = useTranslations("health");
  const router = useRouter();
  const [step, setStep] = useState<"consent" | "form">(consentRequired ? "consent" : "form");
  const [day, setDay] = useState(today);
  const [weight, setWeight] = useState("");
  const [height, setHeight] = useState("");
  const [errors, setErrors] = useState<Errors>({});
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [consentError, setConsentError] = useState<string | null>(null);
  const changed = weight !== "" || height !== "";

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

  const validate = (w: number | null, h: number | null): Errors => {
    const found: Errors = {};
    if (!day) found.measured_on = t("measurementDateRequired");
    else if (day > today) found.measured_on = t("measurementDateFuture");
    else if (birthDate && day < birthDate) found.measured_on = t("vaccineDateBeforeBirth");
    if (w === null && h === null) {
      found.weight_kg = t("measurementOneRequired");
      found.height_cm = t("measurementOneRequired");
    }
    if (w !== null && !(w >= MEASUREMENT_LIMITS.weightMin && w <= MEASUREMENT_LIMITS.weightMax)) found.weight_kg = t("measurementWeightRange");
    if (h !== null && !(h >= MEASUREMENT_LIMITS.heightMin && h <= MEASUREMENT_LIMITS.heightMax)) found.height_cm = t("measurementHeightRange");
    return found;
  };

  const save = async () => {
    const w = parseNumber(weight);
    const h = parseNumber(height);
    const found = validate(w, h);
    setErrors(found);
    const first = (Object.keys(found) as Field[])[0];
    if (first) {
      document.getElementById(`measurement-${first}`)?.focus();
      return;
    }
    setBusy(true);
    setFailed(null);
    try {
      await chartsApi.addMeasurement(workspaceId, recipientId, { measured_on: day, weight_kg: w, height_cm: h });
      onClose();
      toast.success(t("measurementSaved"));
      router.refresh();
    } catch (err) {
      if (err instanceof APIError && err.code === "health_consent_required") {
        setStep("consent");
      } else if (err instanceof APIError && err.code === "validation_error") {
        const field = apiErrorField(err.message);
        if (field === "measurements") setFailed(t("measurementLimit", { max: MEASUREMENT_LIMITS.measurements }));
        else if (field === "measured_on" || field === "weight_kg" || field === "height_cm") setErrors({ [field]: t("fieldError.invalid") });
        else setFailed(t("saveFailedBody"));
      } else {
        setFailed(t("saveFailedBody"));
      }
    } finally {
      setBusy(false);
    }
  };

  const close = () => !busy && onClose();

  if (step === "consent") {
    return (
      <BottomSheet open onClose={close} title={t("measurementAdd")} subtitle={recipientName} closeLabel={t("close")}>
        <HealthConsent recipientName={recipientName} onAccept={() => void accept()} busy={busy} error={consentError} />
      </BottomSheet>
    );
  }

  const input = (name: Field, label: string, value: string, set: (v: string) => void, opts: { date?: boolean; hint?: string }) => {
    const id = `measurement-${name}`;
    const error = errors[name];
    // One shared message under the last field when both are missing.
    const showError = error && !(name === "weight_kg" && errors.height_cm === error);
    return (
      <div>
        <label htmlFor={id} className="mb-2 block text-base font-semibold text-[var(--color-text)]">
          {label}
        </label>
        <input
          id={id}
          type={opts.date ? "date" : "text"}
          inputMode={opts.date ? undefined : "decimal"}
          value={value}
          min={opts.date ? birthDate : undefined}
          max={opts.date ? today : undefined}
          placeholder={opts.hint}
          onChange={(e) => set(e.target.value)}
          aria-invalid={!!error}
          aria-describedby={error ? `${showError ? id : "measurement-height_cm"}-error` : undefined}
          className={cn("input-base w-full", error && "border-[var(--color-error)] focus:border-[var(--color-error)]")}
        />
        {showError && (
          <p id={`${id}-error`} className="mt-1.5 flex items-start gap-1.5 text-base text-[var(--color-error-ink)]">
            <CircleAlert size={20} aria-hidden="true" className="mt-0.5 shrink-0" />
            {error}
          </p>
        )}
      </div>
    );
  };

  return (
    <BottomSheet
      open
      onClose={close}
      preventDismiss={changed}
      title={t("measurementAdd")}
      subtitle={recipientName}
      closeLabel={t("close")}
      footer={
        <button
          type="button"
          onClick={() => void save()}
          disabled={busy}
          aria-busy={busy}
          data-testid="measurement-save"
          className="btn-base btn-primary touch-target w-full text-base"
        >
          {busy && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
          {t("save")}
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
        data-testid="measurement-sheet"
      >
        {failed && (
          <p role="alert" className="flex gap-2 rounded-md bg-[var(--color-error-soft)] px-4 py-3 text-base text-[var(--color-error-ink)]">
            <CircleAlert size={22} aria-hidden="true" className="mt-0.5 shrink-0" />
            {failed}
          </p>
        )}
        {input("measured_on", t("measurementDate"), day, setDay, { date: true })}
        {input("weight_kg", t("measurementWeight"), weight, setWeight, { hint: t("measurementWeightHint") })}
        {input("height_cm", t("measurementHeight"), height, setHeight, { hint: t("measurementHeightHint") })}
        <p className="text-base text-[var(--color-text-muted)]">{t("measurementProfileHint", { name: recipientName })}</p>
      </form>
    </BottomSheet>
  );
}
