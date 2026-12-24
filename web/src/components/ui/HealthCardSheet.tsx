"use client";

// Ubah kartu kesehatan (docs/design/health-records.md §3.1): one scrolling
// sheet, Simpan pinned in the footer. The consent step (§3.2) comes first
// while consent is missing. A 409 health_card_changed keeps the typed input.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Check, CircleAlert, Loader2, Plus, RotateCw, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { APIError } from "@/lib/api-client";
import { ALLERGY_STATUSES, BLOOD_TYPES, RHESUSES } from "@/lib/constants.generated";
import {
  apiErrorField,
  cardForSave,
  EMPTY_HEALTH_CARD,
  HEALTH_LIMITS,
  healthApi,
  validateHealthCardDraft,
  type HealthCard,
  type HealthFieldError,
  type StoredHealthCard,
} from "@/lib/health";
import { BottomSheet } from "./BottomSheet";
import { HealthConsent } from "./HealthConsent";
import { CHIP, CHIP_ON } from "./sheet-fields";

interface HealthCardSheetProps {
  open: boolean;
  onClose: () => void;
  workspaceId: string;
  recipientId: string;
  recipientName: string;
  /** null = first save. */
  card: StoredHealthCard | null;
  consentRequired: boolean;
  /** Free: only allergies and emergency contacts are shown and saved. */
  locked?: boolean;
}

type Step = "consent" | "form" | "discard" | "reload";

export function HealthCardSheet(props: HealthCardSheetProps) {
  // A fresh draft per opening.
  if (!props.open) return null;
  return <CardForm {...props} />;
}

const fieldId = (path: string) => `health-${path.replace(/\./g, "-")}`;

function cloneCard(card: StoredHealthCard | null): HealthCard {
  const c = card ?? EMPTY_HEALTH_CARD;
  return {
    allergy_status: c.allergy_status,
    allergies: c.allergies.map((a) => ({ ...a })),
    conditions: [...c.conditions],
    blood_type: c.blood_type,
    rhesus: c.rhesus,
    doctor: { ...c.doctor },
    contacts: c.contacts.map((x) => ({ ...x })),
    insurance: { ...c.insurance },
    other_notes: c.other_notes,
  };
}

function CardForm({ onClose, workspaceId, recipientId, recipientName, card, consentRequired, locked = false }: HealthCardSheetProps) {
  const t = useTranslations("health");
  const router = useRouter();
  const [saved] = useState(() => cloneCard(card));
  // Pin the version the draft was copied from; router.refresh() can swap
  // `card` while the sheet is open, and saving the old draft against the
  // new version would silently overwrite the other device's change.
  const [baseVersion] = useState(() => card?.version ?? null);
  const [draft, setDraft] = useState<HealthCard>(() => cloneCard(card));
  const [step, setStep] = useState<Step>(consentRequired ? "consent" : "form");
  const [errors, setErrors] = useState<Record<string, HealthFieldError>>({});
  const [submitting, setSubmitting] = useState(false);
  const [saveFailed, setSaveFailed] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [consentBusy, setConsentBusy] = useState(false);
  const [consentError, setConsentError] = useState<string | null>(null);

  // Compare what would be saved, so toggling allergy status back and forth
  // (which leaves an empty row behind) doesn't count as a change.
  const hasChanges = JSON.stringify(cardForSave(draft)) !== JSON.stringify(cardForSave(saved));
  const update = (patch: Partial<HealthCard>) => setDraft((d) => ({ ...d, ...patch }));
  const errorText = (path: string) => (errors[path] ? t(`fieldError.${errors[path]}`) : undefined);

  const requestClose = () => {
    if (submitting) return;
    if (step === "discard" || step === "reload") return setStep("form");
    if ((step === "form" || step === "consent") && hasChanges) return setStep("discard");
    onClose();
  };

  const accept = async () => {
    setConsentBusy(true);
    setConsentError(null);
    try {
      await healthApi.acceptConsent(workspaceId, recipientId);
      setStep("form");
      // The page's consent_required is now stale; refresh it so the next
      // opening goes straight to the form.
      router.refresh();
    } catch {
      setConsentError(t("consentFailed"));
    } finally {
      setConsentBusy(false);
    }
  };

  const submit = async () => {
    const found = validateHealthCardDraft(draft);
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) {
      document.getElementById(fieldId(first))?.focus();
      return;
    }
    setSubmitting(true);
    setSaveFailed(null);
    try {
      await healthApi.saveCard(workspaceId, recipientId, cardForSave(draft), baseVersion, locked);
      onClose();
      toast.success(t("cardSaved"));
      router.refresh();
    } catch (err) {
      if (err instanceof APIError && err.code === "health_card_changed") {
        setConflict(true);
      } else if (err instanceof APIError && err.code === "health_consent_required") {
        setStep("consent");
      } else if (err instanceof APIError && err.code === "validation_error") {
        const field = apiErrorField(err.message);
        if (field) {
          setErrors({ [field]: "invalid" });
          document.getElementById(fieldId(field))?.focus();
        } else {
          setSaveFailed(t("saveFailedBody"));
        }
      } else {
        setSaveFailed(t("saveFailedBody"));
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (step === "discard" || step === "reload") {
    const reload = step === "reload";
    return (
      <BottomSheet
        open
        onClose={() => setStep("form")}
        title={reload ? t("reloadTitle") : t("discardTitle")}
        closeLabel={t("close")}
        footer={
          <div className="grid grid-cols-2 gap-3">
            <button type="button" autoFocus onClick={() => setStep("form")} className="btn-base btn-primary touch-target text-base leading-tight">
              {t("discardKeep")}
            </button>
            <button
              type="button"
              data-testid={reload ? "health-reload-confirm" : "health-discard-confirm"}
              onClick={() => {
                onClose();
                if (reload) router.refresh();
              }}
              className="btn-base btn-danger touch-target text-base"
            >
              {reload ? t("reload") : t("discard")}
            </button>
          </div>
        }
      >
        <p className="pb-1 text-base text-[var(--color-text-muted)]">{reload ? t("reloadBody") : t("discardBody")}</p>
      </BottomSheet>
    );
  }

  if (step === "consent") {
    return (
      <BottomSheet open onClose={requestClose} preventDismiss={hasChanges} title={t("editTitle")} subtitle={recipientName} closeLabel={t("close")}>
        <HealthConsent recipientName={recipientName} onAccept={() => void accept()} busy={consentBusy} error={consentError} />
      </BottomSheet>
    );
  }

  const chip = (key: string, label: string, on: boolean, onClick: () => void, disabled?: boolean) => (
    <button
      key={key}
      type="button"
      aria-pressed={on}
      disabled={disabled}
      onClick={onClick}
      data-testid={`health-chip-${key}`}
      className={cn(CHIP, "w-auto", on && CHIP_ON)}
    >
      {on && <Check size={18} aria-hidden="true" />}
      {label}
    </button>
  );
  const errorCount = Object.keys(errors).length;

  return (
    <BottomSheet
      open
      onClose={requestClose}
      preventDismiss={hasChanges}
      title={t("editTitle")}
      subtitle={recipientName}
      closeLabel={t("close")}
      footer={
        <button
          type="button"
          onClick={() => void submit()}
          disabled={submitting || conflict}
          aria-busy={submitting}
          data-testid="health-card-save"
          className="btn-base btn-primary touch-target w-full text-base"
        >
          {submitting && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
          {t("save")}
        </button>
      }
    >
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="space-y-6 pb-1"
        data-testid="health-card-sheet"
      >
        {conflict && (
          <div role="alert" data-testid="health-card-conflict" className="space-y-3 rounded-md bg-[var(--color-warning-soft)] px-4 py-3 text-base text-[var(--color-warning-ink)]">
            <p className="flex gap-2">
              <CircleAlert size={22} aria-hidden="true" className="mt-0.5 shrink-0" />
              {t("conflict")}
            </p>
            <button type="button" onClick={() => setStep("reload")} className="btn-base btn-secondary touch-target w-full text-base">
              <RotateCw size={20} aria-hidden="true" />
              {t("reload")}
            </button>
          </div>
        )}
        {(errorCount > 0 || saveFailed) && (
          <p role="alert" className="flex gap-2 rounded-md bg-[var(--color-error-soft)] px-4 py-3 text-base text-[var(--color-error-ink)]">
            <CircleAlert size={22} aria-hidden="true" className="mt-0.5 shrink-0" />
            <strong className="font-semibold">{saveFailed ?? t("checkFields", { count: errorCount })}</strong>
          </p>
        )}

        {/* 1. Alergi */}
        <fieldset className="space-y-3">
          <legend className="mb-2 text-base font-semibold text-[var(--color-text)]">{t("allergyHeading")}</legend>
          <div className="flex flex-wrap gap-2">
            {ALLERGY_STATUSES.map((s) =>
              chip(`allergy-${s}`, t(`allergyStatus.${s}`), draft.allergy_status === s, () =>
                update({
                  allergy_status: s,
                  allergies: s === "listed" && draft.allergies.length === 0 ? [{ name: "", reaction: "" }] : draft.allergies,
                })
              )
            )}
          </div>
          {errors.allergies && (
            <p id={fieldId("allergies")} tabIndex={-1} role="alert" className="text-base text-[var(--color-error-ink)]">
              {errorText("allergies")}
            </p>
          )}
          {draft.allergy_status === "listed" && (
            <RowList
              rows={draft.allergies}
              max={HEALTH_LIMITS.allergies}
              addLabel={t("addAllergy")}
              removeLabel={(n) => t("removeAllergy", { n })}
              onAdd={() => update({ allergies: [...draft.allergies, { name: "", reaction: "" }] })}
              onRemove={(i) => update({ allergies: draft.allergies.filter((_, j) => j !== i) })}
              testId="health-allergy"
              render={(a, i) => (
                <>
                  <TextField
                    id={fieldId(`allergies.${i}.name`)}
                    label={t("allergyName")}
                    value={a.name}
                    maxLength={HEALTH_LIMITS.name}
                    error={errorText(`allergies.${i}.name`)}
                    onChange={(v) => update({ allergies: draft.allergies.map((x, j) => (j === i ? { ...x, name: v } : x)) })}
                  />
                  <TextField
                    id={fieldId(`allergies.${i}.reaction`)}
                    label={t("allergyReaction")}
                    value={a.reaction}
                    maxLength={HEALTH_LIMITS.reaction}
                    error={errorText(`allergies.${i}.reaction`)}
                    onChange={(v) => update({ allergies: draft.allergies.map((x, j) => (j === i ? { ...x, reaction: v } : x)) })}
                  />
                </>
              )}
            />
          )}
        </fieldset>

        {!locked && (
          <>
            {/* 2. Kondisi */}
            <fieldset className="space-y-3">
              <legend className="mb-2 text-base font-semibold text-[var(--color-text)]">{t("conditions")}</legend>
              <RowList
                rows={draft.conditions}
                max={HEALTH_LIMITS.conditions}
                addLabel={t("addCondition")}
                removeLabel={(n) => t("removeCondition", { n })}
                onAdd={() => update({ conditions: [...draft.conditions, ""] })}
                onRemove={(i) => update({ conditions: draft.conditions.filter((_, j) => j !== i) })}
                testId="health-condition"
                render={(c, i) => (
                  <TextField
                    id={fieldId(`conditions.${i}`)}
                    label={t("conditionLabel", { n: i + 1 })}
                    value={c}
                    maxLength={HEALTH_LIMITS.name}
                    error={errorText(`conditions.${i}`)}
                    onChange={(v) => update({ conditions: draft.conditions.map((x, j) => (j === i ? v : x)) })}
                  />
                )}
              />
            </fieldset>

            {/* 3. Golongan darah */}
            <fieldset className="space-y-3">
              <legend className="mb-2 text-base font-semibold text-[var(--color-text)]">{t("bloodType")}</legend>
              <div className="flex flex-wrap gap-2">
                {BLOOD_TYPES.map((b) =>
                  chip(`blood-${b}`, b, draft.blood_type === b, () =>
                    update(draft.blood_type === b ? { blood_type: "", rhesus: "" } : { blood_type: b })
                  )
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                {RHESUSES.map((r) =>
                  chip(
                    `rhesus-${r}`,
                    t(`rhesusChip.${r}`),
                    draft.rhesus === r,
                    () => update({ rhesus: draft.rhesus === r ? "" : r }),
                    !draft.blood_type
                  )
                )}
              </div>
            </fieldset>
          </>
        )}

        {/* 4. Kontak darurat */}
        <fieldset className="space-y-3">
          <legend className="mb-2 text-base font-semibold text-[var(--color-text)]">{t("contactsHeading")}</legend>
          <RowList
            rows={draft.contacts}
            max={HEALTH_LIMITS.contacts}
            addLabel={t("addContact")}
            removeLabel={(n) => t("removeContact", { n })}
            onAdd={() => update({ contacts: [...draft.contacts, { name: "", relation: "", phone: "" }] })}
            onRemove={(i) => update({ contacts: draft.contacts.filter((_, j) => j !== i) })}
            testId="health-contact"
            render={(c, i) => {
              const set = (patch: Partial<typeof c>) =>
                update({ contacts: draft.contacts.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
              return (
                <>
                  <TextField id={fieldId(`contacts.${i}.name`)} label={t("contactName")} value={c.name} maxLength={HEALTH_LIMITS.name} error={errorText(`contacts.${i}.name`)} onChange={(v) => set({ name: v })} />
                  <TextField id={fieldId(`contacts.${i}.relation`)} label={t("contactRelation")} value={c.relation} maxLength={HEALTH_LIMITS.name} error={errorText(`contacts.${i}.relation`)} onChange={(v) => set({ relation: v })} />
                  <TextField id={fieldId(`contacts.${i}.phone`)} label={t("phone")} type="tel" value={c.phone} maxLength={20} error={errorText(`contacts.${i}.phone`)} onChange={(v) => set({ phone: v })} />
                </>
              );
            }}
          />
        </fieldset>

        {!locked && (
          <>
            {/* 5. Dokter */}
            <fieldset className="space-y-3">
              <legend className="mb-2 text-base font-semibold text-[var(--color-text)]">{t("doctorHeading")}</legend>
              <TextField id={fieldId("doctor.name")} label={t("doctorName")} value={draft.doctor.name} maxLength={HEALTH_LIMITS.name} error={errorText("doctor.name")} onChange={(v) => update({ doctor: { ...draft.doctor, name: v } })} />
              <TextField id={fieldId("doctor.place")} label={t("doctorPlace")} value={draft.doctor.place} maxLength={HEALTH_LIMITS.name} error={errorText("doctor.place")} onChange={(v) => update({ doctor: { ...draft.doctor, place: v } })} />
              <TextField id={fieldId("doctor.phone")} label={t("phone")} type="tel" value={draft.doctor.phone} maxLength={20} error={errorText("doctor.phone")} onChange={(v) => update({ doctor: { ...draft.doctor, phone: v } })} />
            </fieldset>

            {/* 6. Asuransi */}
            <fieldset className="space-y-3">
              <legend className="mb-2 text-base font-semibold text-[var(--color-text)]">{t("insuranceHeading")}</legend>
              <TextField id={fieldId("insurance.bpjs_number")} label={t("bpjsNumber")} inputMode="numeric" value={draft.insurance.bpjs_number} maxLength={HEALTH_LIMITS.name} error={errorText("insurance.bpjs_number")} onChange={(v) => update({ insurance: { ...draft.insurance, bpjs_number: v } })} />
              <TextField id={fieldId("insurance.other_name")} label={t("otherInsuranceName")} value={draft.insurance.other_name} maxLength={HEALTH_LIMITS.name} error={errorText("insurance.other_name")} onChange={(v) => update({ insurance: { ...draft.insurance, other_name: v } })} />
              <TextField id={fieldId("insurance.other_number")} label={t("otherInsuranceNumber")} value={draft.insurance.other_number} maxLength={HEALTH_LIMITS.name} error={errorText("insurance.other_number")} onChange={(v) => update({ insurance: { ...draft.insurance, other_number: v } })} />
            </fieldset>

            {/* 7. Catatan lain */}
            <div>
              <label htmlFor={fieldId("other_notes")} className="mb-2 block text-base font-semibold text-[var(--color-text)]">
                {t("otherNotes")}
              </label>
              <textarea
                id={fieldId("other_notes")}
                rows={3}
                maxLength={HEALTH_LIMITS.otherNotes}
                value={draft.other_notes}
                onChange={(e) => update({ other_notes: e.target.value })}
                className="input-base h-auto! w-full resize-none py-3!"
              />
            </div>
          </>
        )}
      </form>
    </BottomSheet>
  );
}

function RowList<T>({
  rows,
  max,
  addLabel,
  removeLabel,
  onAdd,
  onRemove,
  render,
  testId,
}: {
  rows: T[];
  max: number;
  addLabel: string;
  removeLabel: (n: number) => string;
  onAdd: () => void;
  onRemove: (i: number) => void;
  render: (row: T, i: number) => React.ReactNode;
  testId: string;
}) {
  return (
    <div className="space-y-3">
      {rows.map((row, i) => (
        <div key={i} className="relative space-y-3 rounded-md bg-[var(--color-bg)] p-3 pr-14" data-testid={`${testId}-row`}>
          {render(row, i)}
          <button
            type="button"
            onClick={() => onRemove(i)}
            aria-label={removeLabel(i + 1)}
            className="touch-target absolute top-1 right-1 flex items-center justify-center rounded-full text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>
      ))}
      {rows.length < max && (
        <button type="button" onClick={onAdd} data-testid={`${testId}-add`} className="btn-base btn-secondary touch-target w-full text-base">
          <Plus size={20} aria-hidden="true" />
          {addLabel}
        </button>
      )}
    </div>
  );
}

function TextField({
  id,
  label,
  value,
  onChange,
  error,
  maxLength,
  type = "text",
  inputMode,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  error?: string;
  maxLength: number;
  type?: "text" | "tel";
  inputMode?: "numeric";
}) {
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-base font-medium text-[var(--color-text)]">
        {label}
      </label>
      <input
        id={id}
        type={type}
        inputMode={inputMode}
        value={value}
        maxLength={maxLength}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={!!error}
        aria-describedby={error ? `${id}-error` : undefined}
        className={cn("input-base w-full", error && "border-[var(--color-error)] focus:border-[var(--color-error)]")}
      />
      {error && (
        <p id={`${id}-error`} className="text-base text-[var(--color-error-ink)]">
          {error}
        </p>
      )}
    </div>
  );
}

/** "Ubah kartu" / "Isi kartu" button plus its sheet, for the card page. */
export function HealthCardEditButton(props: Omit<HealthCardSheetProps, "open" | "onClose">) {
  const t = useTranslations("health");
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} data-testid="health-card-edit" className="btn-base btn-primary touch-target w-full text-base">
        {props.locked ? t("editCardFree") : props.card ? t("editCard") : t("fillCard")}
      </button>
      <HealthCardSheet {...props} open={open} onClose={() => setOpen(false)} />
    </>
  );
}
