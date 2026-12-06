"use client";

// Ubah profil (docs/design/invite-and-edit.md §2, variant A): one scrolling
// sheet with Simpan pinned in the footer. Photo (uploaded on pick, applied
// on Simpan), names, what gets logged as pastel tiles, and the optional
// details. Closing with changes asks "Buang perubahan?" in the sheet.

import { useCallback, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Camera, CircleAlert, Loader2, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import { APIError, recipientApi, uploadsApi, type Recipient } from "@/lib/api-client";
import { MODULES, type Module } from "@/lib/constants.generated";
import { compressPhoto } from "@/lib/photo";
import {
  detailsDraftFrom,
  parseRecipientDetails,
  sameDetails,
  type RecipientDetailsDraft,
  type RecipientDetailsErrors,
} from "@/lib/recipient-details";
import { BottomSheet } from "./BottomSheet";
import { ModulePicker } from "./ModulePicker";
import { RecipientDetailsFields } from "./RecipientDetailsFields";

interface EditRecipientSheetProps {
  open: boolean;
  onClose: () => void;
  recipient: Recipient;
  workspaceId: string;
  onUpdated: (updated: Recipient) => void;
}

// Same cap as an invitee's name. The API stores TEXT, so this keeps a
// pasted paragraph out of headings and report bylines.
const NAME_MAX = 100;
const DETAILS_ID = "edit-recipient-details";
// Field ids in page order, for "focus the first invalid field".
const FOCUS_ORDER = [
  ["fullName", "edit-recipient-full-name"],
  ["modules", "module-first"],
  ["dateOfBirth", `${DETAILS_ID}-dob`],
  ["weightKg", `${DETAILS_ID}-weight`],
  ["heightCm", `${DETAILS_ID}-height`],
] as const;

// The saved modules in canonical order, so a reorder alone is not a change.
const savedModulesOf = (recipient: Recipient): Module[] =>
  MODULES.filter((m) => (recipient.enabled_modules ?? []).includes(m));

type PhotoState = { kind: "idle" } | { kind: "uploading"; preview: string } | { kind: "failed" };

export function EditRecipientSheet({ open, onClose, recipient, workspaceId, onUpdated }: EditRecipientSheetProps) {
  // A fresh form per opening: remounting starts from the saved profile.
  if (!open) return null;
  return <EditForm onClose={onClose} recipient={recipient} workspaceId={workspaceId} onUpdated={onUpdated} />;
}

function EditForm({ onClose, recipient, workspaceId, onUpdated }: Omit<EditRecipientSheetProps, "open">) {
  const t = useTranslations("editRecipient");
  const locale = useLocale();
  const savedDetails = detailsDraftFrom(recipient, locale);
  const savedModules = savedModulesOf(recipient);
  const savedPhoto = recipient.photo_url ?? "";

  const [fullName, setFullName] = useState(recipient.full_name);
  const [displayName, setDisplayName] = useState(recipient.display_name || "");
  const [details, setDetails] = useState<RecipientDetailsDraft>(savedDetails);
  const [modules, setModules] = useState<Module[]>(savedModules);
  const [photoUrl, setPhotoUrl] = useState(savedPhoto);
  const [photo, setPhoto] = useState<PhotoState>({ kind: "idle" });
  const fileInput = useRef<HTMLInputElement>(null);

  const [nameError, setNameError] = useState(false);
  const [modulesError, setModulesError] = useState(false);
  const [detailErrors, setDetailErrors] = useState<RecipientDetailsErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const [saveFailed, setSaveFailed] = useState<string | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const changed = {
    name: fullName !== recipient.full_name || displayName !== (recipient.display_name || ""),
    photo: photoUrl !== savedPhoto,
    modules: modules.join() !== savedModules.join(),
    details: !sameDetails(details, savedDetails),
  };
  const hasChanges = Object.values(changed).some(Boolean);
  const invalidCount = (nameError ? 1 : 0) + (modulesError ? 1 : 0) + Object.keys(detailErrors).length;
  const shownName = recipient.display_name?.trim() || recipient.full_name;

  const requestClose = () => {
    if (submitting) return;
    if (hasChanges) setConfirmDiscard(true);
    else onClose();
  };

  const pickPhoto = async (file: File | undefined) => {
    if (!file) return;
    const preview = URL.createObjectURL(file);
    setPhoto({ kind: "uploading", preview });
    try {
      const blob = await compressPhoto(file);
      const res = await uploadsApi.upload(workspaceId, blob);
      if (!res.data?.url) throw new Error("no url");
      setPhotoUrl(res.data.url);
      setPhoto({ kind: "idle" });
    } catch {
      setPhoto({ kind: "failed" });
    } finally {
      URL.revokeObjectURL(preview);
      if (fileInput.current) fileInput.current.value = "";
    }
  };

  const submit = useCallback(async () => {
    const { values, errors } = parseRecipientDetails(details);
    const badName = fullName.trim() === "";
    // Every recipient needs at least one module, or a caregiver has nothing to log.
    const badModules = modules.length === 0;
    setNameError(badName);
    setModulesError(badModules);
    setDetailErrors(errors);
    const invalid = new Set<string>([
      ...(badName ? ["fullName"] : []),
      ...(badModules ? ["modules"] : []),
      ...Object.keys(errors),
    ]);
    if (invalid.size > 0) {
      const first = FOCUS_ORDER.find(([key]) => invalid.has(key));
      if (first) document.getElementById(first[1])?.focus();
      return;
    }
    setSubmitting(true);
    setSaveFailed(null);
    try {
      const res = await recipientApi.update(workspaceId, recipient.id, {
        full_name: fullName.trim(),
        // Always sent: "" clears the nickname (an absent field keeps it).
        display_name: displayName.trim(),
        enabled_modules: modules,
        // "" removes the photo; the same URL is a no-op.
        photo_url: photoUrl,
        // Likewise for the optional details: "" / null clears a field the
        // owner emptied.
        gender: values.gender ?? "",
        date_of_birth: values.date_of_birth ?? "",
        weight_kg: values.weight_kg,
        height_cm: values.height_cm,
      });
      if (res.data) onUpdated(res.data);
      // DESIGN.md §8.7: close straight away and confirm with a toast.
      onClose();
      toast.success(t("saved"));
    } catch (err) {
      if (err instanceof APIError && err.code === "validation_error" && err.message.startsWith("full_name")) {
        setNameError(true);
      } else {
        setSaveFailed(err instanceof APIError && err.status < 500 && err.status !== 429 ? err.message : t("saveFailedBody"));
      }
    } finally {
      setSubmitting(false);
    }
  }, [details, fullName, displayName, modules, photoUrl, workspaceId, recipient.id, onUpdated, onClose, t]);

  if (confirmDiscard) {
    const fields = [
      changed.name && t("fieldName"),
      changed.photo && t("fieldPhoto"),
      changed.modules && t("fieldModules"),
      changed.details && t("fieldDetails"),
    ].filter((f): f is string => Boolean(f));
    const list = fields.length > 1 ? `${fields.slice(0, -1).join(", ")} ${t("and")} ${fields[fields.length - 1]}` : fields[0];
    return (
      <BottomSheet
        open
        onClose={() => setConfirmDiscard(false)}
        title={t("discardTitle")}
        closeLabel={t("close")}
        footer={
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              autoFocus
              onClick={() => setConfirmDiscard(false)}
              data-testid="edit-discard-keep"
              className="btn-base btn-primary touch-target text-base leading-tight"
            >
              {t("discardKeep")}
            </button>
            <button type="button" onClick={onClose} data-testid="edit-discard-confirm" className="btn-base btn-danger touch-target text-base">
              {t("discard")}
            </button>
          </div>
        }
      >
        <p className="pb-1 text-base text-[var(--color-text-muted)]">{t("discardBody", { fields: list, name: shownName })}</p>
      </BottomSheet>
    );
  }

  const thumb = photo.kind === "uploading" ? photo.preview : photoUrl;
  const initial = (displayName.trim() || fullName.trim() || recipient.full_name).charAt(0).toUpperCase();

  return (
    <BottomSheet
      open
      onClose={requestClose}
      title={t("title")}
      closeLabel={t("close")}
      footer={
        <button
          type="button"
          onClick={() => void submit()}
          disabled={submitting || photo.kind === "uploading" || (!hasChanges && !saveFailed)}
          aria-busy={submitting}
          data-testid="edit-save"
          className="btn-base btn-primary touch-target w-full text-base"
        >
          {submitting && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
          {saveFailed ? t("saveRetry") : t("save")}
        </button>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        noValidate
        className="space-y-5 pb-1"
        data-testid="edit-recipient-sheet"
      >
        {(invalidCount > 0 || saveFailed) && (
          <div role="alert" className="flex gap-2 rounded-md bg-[var(--color-error-soft)] px-4 py-3 text-base text-[var(--color-error-ink)]">
            <CircleAlert size={22} aria-hidden="true" className="mt-0.5 shrink-0" />
            {saveFailed ? (
              <span>
                <strong className="block font-semibold">{t("saveFailedTitle")}</strong>
                {saveFailed}
              </span>
            ) : (
              <strong className="font-semibold">{t("checkFields", { count: invalidCount })}</strong>
            )}
          </div>
        )}

        {/* 1. Foto */}
        <div>
          <div className="flex items-center gap-4">
            <span className="relative h-22 w-22 shrink-0 overflow-hidden rounded-xl bg-[var(--color-highlight-soft)]" data-testid="edit-photo">
              {thumb ? (
                // Owner-uploaded photo on the media host (or a local preview).
                // eslint-disable-next-line @next/next/no-img-element
                <img src={thumb} alt="" className={cn("h-full w-full object-cover", photo.kind === "uploading" && "opacity-60")} />
              ) : (
                <span aria-hidden="true" className="flex h-full w-full items-center justify-center font-heading text-[34px] font-bold text-[var(--color-highlight-ink)]">
                  {initial}
                </span>
              )}
              {photo.kind === "uploading" && (
                <span role="status" aria-label={t("photoUploading")} className="absolute inset-x-0 bottom-0 h-1.5 overflow-hidden bg-[var(--color-border)]">
                  <span className="block h-full w-1/2 animate-pulse bg-[var(--color-accent)]" />
                </span>
              )}
            </span>
            <div className="min-w-0 flex-1">
              <button
                type="button"
                onClick={() => fileInput.current?.click()}
                disabled={photo.kind === "uploading"}
                data-testid="edit-photo-pick"
                className="btn-base btn-secondary touch-target gap-2 px-4 text-base"
              >
                {photo.kind === "uploading" ? <Loader2 size={20} aria-hidden="true" className="animate-spin" /> : <Camera size={20} aria-hidden="true" />}
                {photo.kind === "failed" ? t("photoPick") : photoUrl ? t("photoChange") : t("photoAdd")}
              </button>
              {photoUrl && photo.kind !== "uploading" && (
                <button
                  type="button"
                  onClick={() => {
                    setPhotoUrl("");
                    setPhoto({ kind: "idle" });
                  }}
                  data-testid="edit-photo-remove"
                  className="touch-target flex items-center gap-1.5 rounded-md px-1 text-base font-semibold text-[var(--color-error-ink)] hover:bg-[var(--color-error-soft)]"
                >
                  <Trash2 size={18} aria-hidden="true" />
                  {t("photoRemove")}
                </button>
              )}
            </div>
          </div>
          {photo.kind === "failed" && (
            <p role="alert" className="mt-2 flex items-start gap-1.5 text-base text-[var(--color-error-ink)]" data-testid="edit-photo-failed">
              <CircleAlert size={20} aria-hidden="true" className="mt-0.5 shrink-0" />
              {t("photoFailed")}
            </p>
          )}
          <input
            ref={fileInput}
            type="file"
            accept="image/*"
            className="hidden"
            data-testid="edit-photo-input"
            onChange={(e) => void pickPhoto(e.target.files?.[0])}
          />
        </div>

        {/* 2. Names */}
        <div>
          <label htmlFor="edit-recipient-full-name" className="mb-1 block text-base font-semibold text-[var(--color-text)]">
            {t("fullName")}
          </label>
          <input
            id="edit-recipient-full-name"
            type="text"
            required
            maxLength={NAME_MAX}
            autoComplete="off"
            value={fullName}
            onChange={(e) => {
              setFullName(e.target.value);
              setNameError(false);
            }}
            aria-invalid={nameError}
            aria-describedby={nameError ? "edit-recipient-full-name-error" : undefined}
            className={cn("input-base w-full text-base!", nameError && "border-2! border-[color:var(--color-error)]!")}
          />
          {nameError && (
            <p id="edit-recipient-full-name-error" className="mt-1 flex items-start gap-1.5 text-base text-[var(--color-error-ink)]">
              <CircleAlert size={20} aria-hidden="true" className="mt-0.5 shrink-0" />
              {t("nameRequired")}
            </p>
          )}
        </div>
        <div>
          <label htmlFor="edit-recipient-display-name" className="mb-1 block text-base font-semibold text-[var(--color-text)]">
            {t("displayName")}
          </label>
          <input
            id="edit-recipient-display-name"
            type="text"
            maxLength={NAME_MAX}
            autoComplete="off"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            aria-describedby="edit-recipient-display-hint"
            className="input-base w-full text-base!"
          />
          <p id="edit-recipient-display-hint" className="mt-1 text-base text-[var(--color-text-muted)]">
            {t("displayNameHint")}
          </p>
        </div>

        {/* 3. Yang dicatat */}
        <fieldset>
          <legend className="text-base font-semibold text-[var(--color-text)]">{t("modules")}</legend>
          <p className="mb-2 text-base text-[var(--color-text-muted)]">{t("modulesHint")}</p>
          {/* Focus target for "first invalid field". */}
          <span id="module-first" tabIndex={-1} />
          <ModulePicker
            value={modules}
            onChange={(next) => {
              setModules(next);
              setModulesError(false);
            }}
            label={t("modules")}
            errorId={modulesError ? "edit-modules-error" : undefined}
          />
          {modulesError && (
            <p id="edit-modules-error" className="mt-2 flex items-start gap-1.5 text-base text-[var(--color-error-ink)]">
              <CircleAlert size={20} aria-hidden="true" className="mt-0.5 shrink-0" />
              {t("modulesRequired")}
            </p>
          )}
        </fieldset>

        {/* 4. Detail */}
        <RecipientDetailsFields
          idPrefix={DETAILS_ID}
          value={details}
          onChange={(next) => {
            setDetails(next);
            setDetailErrors({});
          }}
          errors={detailErrors}
        />
      </form>
    </BottomSheet>
  );
}
