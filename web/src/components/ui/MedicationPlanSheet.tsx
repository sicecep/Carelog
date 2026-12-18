"use client";

// Tambah / Ubah obat (docs/design/health-mockups step 1 mockup 5, revised by
// step 2 mockup 15): name, dose, 1–6 times, every day or chosen weekdays, a
// meal rule, start and optional end day, a note. Consent comes first when
// adding without it; closing with changes asks before discarding.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Check, CircleAlert, Loader2, Plus, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { APIError } from "@/lib/api-client";
import { MEAL_INSTRUCTIONS } from "@/lib/constants.generated";
import { apiErrorField, healthApi } from "@/lib/health";
import {
  ALL_WEEKDAYS,
  formatPlanTime,
  formatWeekdays,
  isEveryDay,
  MEDICATION_LIMITS,
  medicationApi,
  type MedicationPlan,
  type MedicationPlanInput,
} from "@/lib/medication";
import { BottomSheet } from "./BottomSheet";
import { HealthConsent } from "./HealthConsent";
import { CHIP, CHIP_ON } from "./sheet-fields";

export interface MedicationPlanSheetProps {
  open: boolean;
  onClose: () => void;
  workspaceId: string;
  recipientId: string;
  recipientName: string;
  /** The workspace's today, YYYY-MM-DD. */
  today: string;
  /** Set when editing. */
  plan?: MedicationPlan;
  consentRequired: boolean;
}

type Step = "consent" | "form" | "discard";
type Field = "name" | "dose_text" | "times" | "weekdays" | "start_on" | "ends_on" | "note";
type FieldErrors = Partial<Record<Field, string>>;

export function MedicationPlanSheet(props: MedicationPlanSheetProps) {
  if (!props.open) return null;
  return <PlanForm {...props} />;
}

function emptyInput(today: string): MedicationPlanInput {
  return { name: "", dose_text: "", meal_instruction: "", note: "", times: [], weekdays: [...ALL_WEEKDAYS], start_on: today, ends_on: "" };
}

function sameInput(a: MedicationPlanInput, b: MedicationPlanInput): boolean {
  return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
}

function normalize(input: MedicationPlanInput): MedicationPlanInput {
  return {
    ...input,
    name: input.name.trim(),
    dose_text: input.dose_text.trim(),
    note: input.note.trim(),
    times: [...new Set(input.times.filter(Boolean))].sort(),
    weekdays: [...input.weekdays].sort((x, y) => x - y),
  };
}

function PlanForm({ onClose, workspaceId, recipientId, recipientName, today, plan, consentRequired }: MedicationPlanSheetProps) {
  const t = useTranslations("health");
  const locale = useLocale();
  const router = useRouter();
  const initial: MedicationPlanInput = plan
    ? {
        name: plan.name,
        dose_text: plan.dose_text,
        meal_instruction: plan.meal_instruction,
        note: plan.note,
        times: plan.times,
        weekdays: plan.weekdays,
        start_on: plan.start_on,
        ends_on: plan.ends_on,
      }
    : emptyInput(today);
  const [input, setInput] = useState<MedicationPlanInput>(initial);
  const [pickDays, setPickDays] = useState(!isEveryDay(initial.weekdays));
  const [step, setStep] = useState<Step>(consentRequired && !plan ? "consent" : "form");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [consentError, setConsentError] = useState<string | null>(null);

  const draft: MedicationPlanInput = { ...input, weekdays: pickDays ? input.weekdays : [...ALL_WEEKDAYS] };
  const isChanged = !sameInput(draft, initial);
  const title = plan ? t("planEditTitle") : t("planTitle");
  const set = <K extends keyof MedicationPlanInput>(key: K, value: MedicationPlanInput[K]) =>
    setInput((prev) => ({ ...prev, [key]: value }));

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

  const validate = (d: MedicationPlanInput): FieldErrors => {
    const found: FieldErrors = {};
    if (!d.name.trim()) found.name = t("fieldError.required");
    if (!d.dose_text.trim()) found.dose_text = t("fieldError.required");
    if (d.times.filter(Boolean).length === 0) found.times = t("planTimesRequired");
    if (d.weekdays.length === 0) found.weekdays = t("planDaysRequired");
    if (!d.start_on) found.start_on = t("fieldError.required");
    else if (!plan && d.start_on < today) found.start_on = t("planStartPast");
    if (d.ends_on && d.start_on && d.ends_on < d.start_on) found.ends_on = t("planEndBeforeStart");
    return found;
  };

  const save = async () => {
    const found = validate(draft);
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) {
      document.getElementById(`plan-${first}`)?.focus();
      return;
    }
    setBusy(true);
    setFailed(null);
    const body = normalize(draft);
    try {
      if (plan) await medicationApi.updatePlan(workspaceId, recipientId, plan.id, body);
      else await medicationApi.addPlan(workspaceId, recipientId, body);
      onClose();
      toast.success(t("planSaved"));
      router.refresh();
    } catch (err) {
      if (err instanceof APIError && err.code === "health_consent_required") {
        setStep("consent");
      } else if (err instanceof APIError && err.code === "medication_plan_closed") {
        setFailed(t("planClosed"));
      } else if (err instanceof APIError && err.code === "validation_error") {
        const field = apiErrorField(err.message);
        if (field === "medications") setFailed(t("planLimit", { max: MEDICATION_LIMITS.plans }));
        else if (field === "start_on" && !plan) setErrors({ start_on: t("planStartPast") });
        else if (field && field in body) setErrors({ [field]: t("fieldError.invalid") });
        else setFailed(t("saveFailedBody"));
      } else {
        setFailed(t("saveFailedBody"));
      }
    } finally {
      setBusy(false);
    }
  };

  const requestClose = () => {
    if (busy) return;
    if (step === "discard") return setStep("form");
    if (isChanged) return setStep("discard");
    onClose();
  };

  if (step === "consent") {
    return (
      <BottomSheet open onClose={requestClose} preventDismiss={isChanged} title={title} subtitle={recipientName} closeLabel={t("close")}>
        <HealthConsent recipientName={recipientName} onAccept={() => void accept()} busy={busy} error={consentError} />
      </BottomSheet>
    );
  }

  if (step === "discard") {
    return (
      <BottomSheet
        open
        onClose={() => setStep("form")}
        title={t("discardTitle")}
        closeLabel={t("close")}
        footer={
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              autoFocus
              onClick={() => setStep("form")}
              data-testid="plan-discard-keep"
              className="btn-base btn-primary touch-target text-base leading-tight"
            >
              {t("discardKeep")}
            </button>
            <button type="button" onClick={onClose} data-testid="plan-discard-confirm" className="btn-base btn-danger touch-target text-base">
              {t("discard")}
            </button>
          </div>
        }
      >
        <p className="pb-1 text-base text-[var(--color-text-muted)]">{t("discardBody")}</p>
      </BottomSheet>
    );
  }

  const chip = (key: string, label: string, on: boolean, onClick: () => void, testId: string) => (
    <button key={key} type="button" aria-pressed={on} onClick={onClick} data-testid={testId} className={cn(CHIP, "w-auto", on && CHIP_ON)}>
      {on && <Check size={18} aria-hidden="true" />}
      {label}
    </button>
  );
  const errorClass = (field: Field) => errors[field] && "border-[var(--color-error)] focus:border-[var(--color-error)]";
  const errorLine = (field: Field) =>
    errors[field] && (
      <p id={`plan-${field}-error`} className="mt-1.5 text-base text-[var(--color-error-ink)]">
        {errors[field]}
      </p>
    );
  const label = (htmlFor: string, text: string) => (
    <label htmlFor={htmlFor} className="mb-2 block text-base font-semibold text-[var(--color-text)]">
      {text}
    </label>
  );
  const setTime = (i: number, value: string) => set("times", input.times.map((v, j) => (j === i ? value : v)));
  const toggleDay = (d: number) =>
    set("weekdays", input.weekdays.includes(d) ? input.weekdays.filter((x) => x !== d) : [...input.weekdays, d]);

  return (
    <BottomSheet
      open
      onClose={requestClose}
      preventDismiss={isChanged}
      title={title}
      subtitle={recipientName}
      closeLabel={t("close")}
      footer={
        <div className="space-y-3">
          <p className="text-base text-[var(--color-text-muted)]">{t("planFooter")}</p>
          <button
            type="button"
            onClick={() => void save()}
            disabled={busy}
            aria-busy={busy}
            data-testid="plan-save"
            className="btn-base btn-primary touch-target w-full text-base"
          >
            {busy && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
            {t("planSave")}
          </button>
        </div>
      }
    >
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        className="space-y-5 pb-1"
        data-testid="plan-sheet"
      >
        {failed && (
          <p role="alert" className="flex gap-2 rounded-md bg-[var(--color-error-soft)] px-4 py-3 text-base text-[var(--color-error-ink)]">
            <CircleAlert size={22} aria-hidden="true" className="mt-0.5 shrink-0" />
            {failed}
          </p>
        )}

        <div>
          {label("plan-name", t("planName"))}
          <input
            id="plan-name"
            value={input.name}
            maxLength={MEDICATION_LIMITS.name}
            onChange={(e) => set("name", e.target.value)}
            aria-invalid={!!errors.name}
            aria-describedby={errors.name ? "plan-name-error" : undefined}
            className={cn("input-base w-full", errorClass("name"))}
          />
          {errorLine("name")}
        </div>

        <div>
          {label("plan-dose_text", t("planDose"))}
          <input
            id="plan-dose_text"
            value={input.dose_text}
            maxLength={MEDICATION_LIMITS.dose}
            placeholder={t("planDoseHint")}
            onChange={(e) => set("dose_text", e.target.value)}
            aria-invalid={!!errors.dose_text}
            aria-describedby={errors.dose_text ? "plan-dose_text-error" : undefined}
            className={cn("input-base w-full", errorClass("dose_text"))}
          />
          {errorLine("dose_text")}
        </div>

        <fieldset id="plan-times" tabIndex={-1} aria-describedby={errors.times ? "plan-times-error" : undefined}>
          <legend className="mb-2 text-base font-semibold text-[var(--color-text)]">{t("planTimes")}</legend>
          <div className="flex flex-wrap gap-2">
            {input.times.map((time, i) => (
              <div
                key={i}
                className="flex items-center rounded-md border-[1.5px] border-[var(--color-border-control)] bg-[var(--color-surface)] pl-2"
                data-testid={`plan-time-${i}`}
              >
                <input
                  type="time"
                  value={time}
                  aria-label={time ? formatPlanTime(time, locale) : t("planNewTime")}
                  onChange={(e) => setTime(i, e.target.value)}
                  className="h-14 rounded-md bg-transparent text-base text-[var(--color-text)] tabular-nums outline-none"
                />
                <button
                  type="button"
                  onClick={() => set("times", input.times.filter((_, j) => j !== i))}
                  aria-label={t("planRemoveTime", { time: time ? formatPlanTime(time, locale) : t("planNewTime") })}
                  className="touch-target flex items-center justify-center text-[var(--color-text-muted)]"
                >
                  <X size={20} aria-hidden="true" />
                </button>
              </div>
            ))}
            {input.times.length < MEDICATION_LIMITS.times && (
              <button
                type="button"
                onClick={() => set("times", [...input.times, ""])}
                aria-label={t("planAddTimeLabel")}
                data-testid="plan-add-time"
                className={cn(CHIP, "w-auto")}
              >
                <Plus size={18} aria-hidden="true" />
                {t("planAddTime")}
              </button>
            )}
          </div>
          {errorLine("times")}
        </fieldset>

        <fieldset id="plan-weekdays" tabIndex={-1} aria-describedby={errors.weekdays ? "plan-weekdays-error" : undefined}>
          <legend className="mb-2 text-base font-semibold text-[var(--color-text)]">{t("planDays")}</legend>
          <div className="flex flex-wrap gap-2">
            {chip("every", t("planEveryDay"), !pickDays, () => setPickDays(false), "plan-every-day")}
            {chip("pick", t("planPickDays"), pickDays, () => setPickDays(true), "plan-pick-days")}
          </div>
          {pickDays && (
            <div className="mt-2 flex flex-wrap gap-2">
              {ALL_WEEKDAYS.map((d) =>
                chip(String(d), formatWeekdays([d], locale), input.weekdays.includes(d), () => toggleDay(d), `plan-day-${d}`)
              )}
            </div>
          )}
          {errorLine("weekdays")}
        </fieldset>

        <fieldset>
          <legend className="mb-2 text-base font-semibold text-[var(--color-text)]">{t("planMeal")}</legend>
          <div className="flex flex-wrap gap-2">
            {MEAL_INSTRUCTIONS.map((m) =>
              chip(m, t(`mealChip.${m}`), input.meal_instruction === m, () => set("meal_instruction", m), `plan-meal-${m}`)
            )}
            {chip("none", t("mealChip.none"), input.meal_instruction === "", () => set("meal_instruction", ""), "plan-meal-none")}
          </div>
        </fieldset>

        <div>
          {label("plan-start_on", t("planStart"))}
          <input
            id="plan-start_on"
            type="date"
            value={input.start_on}
            min={plan ? undefined : today}
            onChange={(e) => set("start_on", e.target.value)}
            aria-invalid={!!errors.start_on}
            aria-describedby={errors.start_on ? "plan-start_on-error" : undefined}
            className={cn("input-base w-full", errorClass("start_on"))}
          />
          {errorLine("start_on")}
        </div>

        <div>
          {label("plan-ends_on", t("planEnd"))}
          <input
            id="plan-ends_on"
            type="date"
            value={input.ends_on}
            min={input.start_on || today}
            onChange={(e) => set("ends_on", e.target.value)}
            aria-invalid={!!errors.ends_on}
            aria-describedby={errors.ends_on ? "plan-ends_on-error" : undefined}
            className={cn("input-base w-full", errorClass("ends_on"))}
          />
          {errorLine("ends_on")}
        </div>

        <div>
          {label("plan-note", t("planNote"))}
          <textarea
            id="plan-note"
            rows={2}
            value={input.note}
            maxLength={MEDICATION_LIMITS.note}
            placeholder={t("planNoteHint")}
            onChange={(e) => set("note", e.target.value)}
            className="input-base h-auto! w-full resize-none py-3!"
          />
          {errorLine("note")}
        </div>
      </form>
    </BottomSheet>
  );
}
