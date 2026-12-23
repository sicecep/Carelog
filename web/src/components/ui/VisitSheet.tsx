"use client";

// Tambah / Ubah kunjungan (docs/design/health-records.md §5, mockups 17–18).
// The date and the reason are required; the rest may stay empty. The consent
// step comes first when adding while consent is missing. Editing adds a
// confirmed delete. Mirrors VaccineSheet.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { CircleAlert, Loader2, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { APIError } from "@/lib/api-client";
import { apiErrorField, healthApi } from "@/lib/health";
import { healthFilesApi, mergeFiles, type HealthFile } from "@/lib/health-files";
import { dayAfter, formatVisitDay, VISIT_LIMITS, visitsApi, type Visit, type VisitInput } from "@/lib/visits";
import { BottomSheet } from "./BottomSheet";
import { HealthConsent } from "./HealthConsent";
import { HealthPhotos, usePendingPhotos } from "./HealthPhotos";

export interface VisitSheetProps {
  open: boolean;
  onClose: () => void;
  workspaceId: string;
  recipientId: string;
  recipientName: string;
  /** YYYY-MM-DD; the earliest visit date offered. */
  birthDate?: string;
  /** The workspace's today, YYYY-MM-DD; the latest visit date offered. */
  today: string;
  /** Set when editing; the list's current copy, so photo links stay fresh. */
  visit?: Visit;
  /** A new visit was saved but the sheet stays open (photos left to retry). */
  onSaved?: (id: string) => void;
  consentRequired: boolean;
}

type Step = "consent" | "form" | "delete" | "discard";
type Field = keyof VisitInput;
type FieldErrors = Partial<Record<Field, string>>;

const EMPTY: VisitInput = { visited_on: "", next_visit_on: "", reason: "", doctor: "", result: "", advice: "" };
const FIELDS = Object.keys(EMPTY) as Field[];

export function VisitSheet(props: VisitSheetProps) {
  if (!props.open) return null;
  return <VisitForm {...props} />;
}

function VisitForm({ onClose, onSaved, workspaceId, recipientId, recipientName, birthDate, today, visit: current, consentRequired }: VisitSheetProps) {
  const t = useTranslations("health");
  const locale = useLocale();
  const router = useRouter();
  // The saved visit after a first save whose photos did not all upload: the
  // sheet stays open as an edit, and "Coba lagi" retries them.
  const [saved, setSaved] = useState<Visit | undefined>();
  const visit = current ?? saved;
  const photos = usePendingPhotos(workspaceId, recipientId);
  const [uploaded, setUploaded] = useState<HealthFile[]>([]);
  const [deleted, setDeleted] = useState<string[]>([]);
  const files = mergeFiles(visit?.files ?? [], uploaded, deleted);
  const [start, setStart] = useState<VisitInput>(() =>
    current
      ? Object.fromEntries(FIELDS.map((f) => [f, current[f]])) as unknown as VisitInput
      : { ...EMPTY, visited_on: today }
  );
  const [draft, setDraft] = useState<VisitInput>(start);
  // Adding asks for consent up front. Editing opens the form so a delete
  // never needs consent; a save that does comes back as
  // health_consent_required and lands on the consent step.
  const [step, setStep] = useState<Step>(consentRequired && !visit ? "consent" : "form");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [consentError, setConsentError] = useState<string | null>(null);

  const set = (field: Field) => (value: string) => setDraft((d) => ({ ...d, [field]: value }));
  const isChanged = FIELDS.some((f) => draft[f] !== start[f]) || photos.pending.length > 0;
  const title = visit ? t("visitEditTitle") : t("visitAddTitle");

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
    if (!draft.visited_on) found.visited_on = t("visitDateRequired");
    else if (draft.visited_on > today) found.visited_on = t("visitDateFuture");
    else if (birthDate && draft.visited_on < birthDate) found.visited_on = t("vaccineDateBeforeBirth");
    if (!draft.reason.trim()) found.reason = t("fieldError.required");
    if (draft.next_visit_on && draft.visited_on && draft.next_visit_on <= draft.visited_on) found.next_visit_on = t("visitNextAfter");
    return found;
  };

  const save = async () => {
    const found = validate();
    setErrors(found);
    const first = Object.keys(found)[0];
    if (first) {
      document.getElementById(`visit-${first}`)?.focus();
      return;
    }
    setBusy(true);
    setFailed(null);
    const input = Object.fromEntries(FIELDS.map((f) => [f, draft[f].trim()])) as unknown as VisitInput;
    try {
      const res = visit
        ? await visitsApi.update(workspaceId, recipientId, visit.id, input)
        : await visitsApi.add(workspaceId, recipientId, input);
      const stored = res.data;
      if (stored && photos.pending.length > 0) {
        setSaved(stored);
        const failedCount = await uploadPending(stored.id);
        if (failedCount > 0) {
          // The visit is saved; the sheet stays open on the failed photos.
          setDraft(input);
          setStart(input);
          onSaved?.(stored.id);
          router.refresh();
          return;
        }
      }
      done(t("visitSaved"));
    } catch (err) {
      if (err instanceof APIError && err.code === "health_consent_required") {
        setStep("consent");
      } else if (err instanceof APIError && err.code === "validation_error") {
        const field = apiErrorField(err.message);
        if (field === "visits") setFailed(t("visitLimit", { max: VISIT_LIMITS.visits }));
        else if (field && (FIELDS as string[]).includes(field)) setErrors({ [field]: t("fieldError.invalid") });
        else setFailed(t("saveFailedBody"));
      } else {
        setFailed(t("saveFailedBody"));
      }
    } finally {
      setBusy(false);
    }
  };

  const uploadPending = (visitId: string) =>
    photos.uploadAll({ visitId }, (file) => setUploaded((prev) => [...prev, file]));

  const pick = (list: FileList) => {
    photos.add(list, VISIT_LIMITS.photos - files.length - photos.pending.length);
    // A saved visit takes photos at once; a new one waits for "Simpan".
    if (visit) void uploadPending(visit.id).then(() => router.refresh());
  };

  const removeSaved = async (id: string) => {
    await healthFilesApi.remove(workspaceId, recipientId, id);
    setDeleted((prev) => [...prev, id]);
    toast.success(t("photoDeleted"));
    router.refresh();
  };

  const remove = async () => {
    if (!visit) return;
    setBusy(true);
    setFailed(null);
    try {
      await visitsApi.remove(workspaceId, recipientId, visit.id);
      done(t("visitDeleted"));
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
        title={del ? t("visitDeleteTitle") : t("discardTitle")}
        closeLabel={t("close")}
        footer={
          <div className="grid grid-cols-1 gap-3">
            <button
              type="button"
              autoFocus
              onClick={() => setStep("form")}
              data-testid={del ? "visit-delete-cancel" : "visit-discard-keep"}
              className="btn-base btn-primary touch-target text-base leading-tight"
            >
              {del ? t("cancel") : t("discardKeep")}
            </button>
            <button
              type="button"
              onClick={() => (del ? void remove() : onClose())}
              disabled={busy}
              aria-busy={busy}
              data-testid={del ? "visit-delete-confirm" : "visit-discard-confirm"}
              className="btn-base btn-danger touch-target text-base"
            >
              {busy && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
              {del ? t("visitDelete") : t("discard")}
            </button>
          </div>
        }
      >
        <p className="pb-1 text-base text-[var(--color-text-muted)]">
          {del
            ? t("visitDeleteBody", { date: formatVisitDay(visit?.visited_on ?? today, locale), n: files.length })
            : t("discardBody")}
        </p>
      </BottomSheet>
    );
  }

  const field = (name: Field, label: string, opts: { max?: number; multiline?: boolean; type?: "date"; min?: string; max_date?: string; placeholder?: string } = {}) => {
    const id = `visit-${name}`;
    const error = errors[name];
    const common = {
      id,
      value: draft[name],
      onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => set(name)(e.target.value),
      "aria-invalid": !!error,
      "aria-describedby": error ? `${id}-error` : undefined,
      placeholder: opts.placeholder,
    };
    const errorClass = error && "border-[var(--color-error)] focus:border-[var(--color-error)]";
    return (
      <div>
        <label htmlFor={id} className="mb-2 block text-base font-semibold text-[var(--color-text)]">
          {label}
        </label>
        {opts.multiline ? (
          <textarea {...common} rows={3} maxLength={opts.max} className={cn("input-base h-auto! w-full resize-none py-3!", errorClass)} />
        ) : (
          <input
            {...common}
            type={opts.type ?? "text"}
            maxLength={opts.type ? undefined : opts.max}
            min={opts.min}
            max={opts.max_date}
            className={cn("input-base w-full", errorClass)}
          />
        )}
        {error && (
          <p id={`${id}-error`} className="mt-1.5 text-base text-[var(--color-error-ink)]">
            {error}
          </p>
        )}
      </div>
    );
  };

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
          data-testid="visit-save"
          className="btn-base btn-primary touch-target w-full text-base"
        >
          {busy && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
          {visit ? t("visitSaveChanges") : t("visitSave")}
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
        data-testid="visit-sheet"
      >
        {failed && (
          <p role="alert" className="flex gap-2 rounded-md bg-[var(--color-error-soft)] px-4 py-3 text-base text-[var(--color-error-ink)]">
            <CircleAlert size={22} aria-hidden="true" className="mt-0.5 shrink-0" />
            {failed}
          </p>
        )}
        {field("visited_on", t("visitDate"), { type: "date", min: birthDate, max_date: today })}
        {field("reason", t("visitReason"), { max: VISIT_LIMITS.reason, placeholder: t("visitReasonHint") })}
        {field("doctor", t("visitDoctor"), { max: VISIT_LIMITS.doctor })}
        {field("result", t("visitResult"), { max: VISIT_LIMITS.result, multiline: true })}
        {field("advice", t("visitAdvice"), { max: VISIT_LIMITS.advice, multiline: true })}
        {field("next_visit_on", t("visitNextLabel"), { type: "date", min: draft.visited_on ? dayAfter(draft.visited_on) : undefined })}

        <HealthPhotos
          files={files}
          limit={VISIT_LIMITS.photos}
          editable
          pending={photos.pending}
          onPick={pick}
          onRemoveSaved={removeSaved}
          onRemovePending={photos.remove}
          onRetry={visit ? () => void uploadPending(visit.id).then(() => router.refresh()) : undefined}
          label={t("photosVisit")}
          addLabel={t("photosVisitAdd")}
          idPrefix="visit"
        />

        {visit && (
          <button
            type="button"
            onClick={() => setStep("delete")}
            data-testid="visit-delete"
            className="btn-base btn-ghost touch-target w-full text-base text-[var(--color-error-ink)]"
          >
            <Trash2 size={20} aria-hidden="true" />
            {t("visitDelete")}
          </button>
        )}
      </form>
    </BottomSheet>
  );
}
