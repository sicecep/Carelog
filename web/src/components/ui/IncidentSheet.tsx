"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Info, TriangleAlert, CircleAlert, OctagonAlert, PersonStanding, Bandage, BriefcaseMedical, Brain, House, Ellipsis } from "lucide-react";
import { WhatsAppIcon } from "@/components/ui/WhatsAppIcon";
import { cn } from "@/lib/utils";
import {
  APIError,
  incidentApi,
  type Incident,
  type IncidentSeverity,
  type IncidentType,
} from "@/lib/api-client";
import { BottomSheet } from "./BottomSheet";
import { PhotoRow, PHOTO_MAX, usePhotoAttachments } from "./photo-attachments";

interface IncidentSheetProps {
  /** Whether the sheet is open. Controlled by the parent (red FAB). */
  open: boolean;
  onClose: () => void;
  recipientId: string;
  workspaceId: string;
  /** Called after a successful save so the parent can refresh the incident list. */
  onLogged?: (incident: Incident) => void;
}

// Build the WhatsApp share deep link for high/emergency incidents (INC-003).
// wa.me with a prefilled text opens the user's WhatsApp with the report ready
// to forward to the family group — WhatsApp is the coordination channel this
// product replaces, so urgent incidents must flow back into it.
export function buildWhatsAppShareUrl(text: string): string {
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

type Step = "severity" | "details" | "success";

// Native notification for high/emergency incidents (INC-004).
// Tries Web Notification API first (persistent, requiresInteraction), falls
// back to blocking alert() so the signal is never lost.
async function notifyUrgent(title: string, body: string) {
  if (typeof window !== "undefined" && "Notification" in window) {
    if (Notification.permission === "granted") {
      new Notification(title, { body, requireInteraction: true });
      return;
    } else if (Notification.permission !== "denied") {
      const permission = await Notification.requestPermission();
      if (permission === "granted") {
        new Notification(title, { body, requireInteraction: true });
        return;
      }
    }
  }
  alert(`${title.toUpperCase()}\n\n${body}`);
}

// Severity picker (INC-003). Three severities plus emergency; every level pairs
// colour with an icon and a text label so the meaning is never carried by
// colour alone — critical for the "Bu Sari" accessibility bar and for the
// small colour-blind subset of Indonesian users.
// Colours come from the --color-sev-* tokens (DESIGN.md §2.3): low=green,
// medium=amber, high=red, emergency=solid deep red with a pulsing outer ring.
// Only the ring pulses; the tile itself stays still so the label is readable.
const SEVERITY_TILES: {
  id: IncidentSeverity;
  icon: typeof TriangleAlert;
  labelKey: string;
  descKey: string;
  cls: string;
}[] = [
  {
    id: "low",
    icon: Info,
    labelKey: "severity.low.label",
    descKey: "severity.low.desc",
    cls: "border-sev-low bg-sev-low-soft text-sev-low-ink",
  },
  {
    id: "medium",
    icon: TriangleAlert,
    labelKey: "severity.medium.label",
    descKey: "severity.medium.desc",
    cls: "border-sev-medium bg-sev-medium-soft text-sev-medium-ink",
  },
  {
    id: "high",
    icon: CircleAlert,
    labelKey: "severity.high.label",
    descKey: "severity.high.desc",
    cls: "border-sev-high bg-sev-high-soft text-sev-high-ink",
  },
  {
    id: "emergency",
    icon: OctagonAlert,
    labelKey: "severity.emergency.label",
    descKey: "severity.emergency.desc",
    cls: "sev-emergency-ring border-sev-emergency bg-sev-emergency text-white hover:bg-sev-emergency-hover",
  },
];

// Incident types paired with an icon each. The picker was text-only in a
// neutral chip, which read as unstyled and made the six options hard to scan
// at a glance mid-incident — an icon gives each option a distinct shape
// before the label is even read.
const INCIDENT_TYPES: { id: IncidentType; icon: typeof TriangleAlert }[] = [
  { id: "fall", icon: PersonStanding },
  { id: "injury", icon: Bandage },
  { id: "medical", icon: BriefcaseMedical },
  { id: "behavioral", icon: Brain },
  { id: "environmental", icon: House },
  { id: "other", icon: Ellipsis },
];

const DESCRIPTION_MIN = 20;
const DESCRIPTION_MAX = 1000;
const ACTION_MAX = 500;
// How long the success message shows before a low/medium report closes.
const AUTO_CLOSE_MS = 1500;

/**
 * Emergency-path bottom sheet for INC-001/INC-002. Reachable in one tap from
 * anywhere in the app; must work even when the caregiver has NOT checked into
 * a shift. Submission is 3 taps in the happy path:
 *   1. Tap severity
 *   2. Tap incident type
 *   3. Type description → tap Submit
 */
export function IncidentSheet({
  open,
  onClose,
  recipientId,
  workspaceId,
  onLogged,
}: IncidentSheetProps) {
  const t = useTranslations("incidentsheet");
  const tIncidents = useTranslations("incidents");
  const tCommon = useTranslations("common");

  const [step, setStep] = useState<Step>("severity");
  const [severity, setSeverity] = useState<IncidentSeverity | null>(null);
  const [type, setType] = useState<IncidentType | null>(null);
  const [description, setDescription] = useState("");
  const [actionTaken, setActionTaken] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Set only for high/emergency saves: drives the WhatsApp share block on the
  // success step (INC-003).
  const [savedIncident, setSavedIncident] = useState<Incident | null>(null);
  // CGR-015: photos picked before submit; compressed + uploaded on save.
  // Same machinery as the care-log sheet (./photo-attachments).
  const { photos, addPhotos, removePhoto, clearPhotos, uploadPhotos } = usePhotoAttachments();
  // "Buang laporan?" (DESIGN.md §8.5): shown instead of closing when the
  // caregiver taps X on a report that has input.
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  // The low/medium auto-close. Cleared on every reset, so a timer from one
  // report can never close the next one opened within the delay.
  const autoCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const reset = useCallback(() => {
    if (autoCloseTimer.current) {
      clearTimeout(autoCloseTimer.current);
      autoCloseTimer.current = null;
    }
    clearPhotos();
    setStep("severity");
    setSeverity(null);
    setType(null);
    setDescription("");
    setActionTaken("");
    setSubmitting(false);
    setError(null);
    setSavedIncident(null);
    setConfirmDiscard(false);
  }, [clearPhotos]);

  const handleClose = useCallback(() => {
    reset();
    onClose();
  }, [reset, onClose]);

  // Don't leave a timer running after the sheet unmounts.
  useEffect(() => () => {
    if (autoCloseTimer.current) clearTimeout(autoCloseTimer.current);
  }, []);

  // Anything the caregiver typed, picked or attached. Severity alone doesn't
  // count: it is one tap to redo, and asking to confirm it would slow down
  // backing out of a mis-tap.
  const hasInput =
    step === "details" &&
    (type !== null ||
      description.trim() !== "" ||
      actionTaken.trim() !== "" ||
      photos.length > 0);
  // An urgent report waiting to be shared to WhatsApp must not be lost to a
  // stray tap either; it is already saved, so its close button needs no
  // confirmation.
  const preventDismiss = hasInput || (step === "success" && savedIncident !== null);

  // BottomSheet calls this for the close button (and for Escape / a tap
  // outside when they are allowed).
  const requestClose = useCallback(() => {
    if (hasInput) {
      setConfirmDiscard(true);
      return;
    }
    handleClose();
  }, [hasInput, handleClose]);

  const handleSeveritySelect = useCallback((s: IncidentSeverity) => {
    setSeverity(s);
    setError(null);
    setStep("details");
  }, []);

  const handleSubmit = useCallback(async () => {
    if (!severity || !type) return;
    if (description.trim().length < DESCRIPTION_MIN) {
      setError(t("descriptionTooShort", { min: DESCRIPTION_MIN }));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      // CGR-015: photos upload first; a failure here aborts the incident so
      // a "photo attached" promise is never silently broken. Matches the
      // care-log entry ordering.
      const photoUrls = photos.length > 0 ? await uploadPhotos(workspaceId) : undefined;
      const res = await incidentApi.create(workspaceId, recipientId, {
        type,
        severity,
        description: description.trim(),
        action_taken: actionTaken.trim() || undefined,
        photo_urls: photoUrls,
      });
      if (res.data) onLogged?.(res.data);

      // INC-004: high/emergency incidents must break through ambient attention.
      // The owner's push+email is sent server-side; this is the local signal to
      // the caregiver that the urgent report actually left the device — they
      // are often mid-crisis and will not read a subtle toast.
      if (severity === "high" || severity === "emergency") {
        void notifyUrgent(t("urgentNotifyTitle"), t("urgentNotifyBody"));
        // INC-003: keep the sheet open on the success step so the caregiver
        // can forward the report to the family WhatsApp group. No auto-close —
        // dismissing an urgent share by timeout would lose the handoff moment.
        setSavedIncident(res.data);
        setStep("success");
      } else {
        setStep("success");
        autoCloseTimer.current = setTimeout(handleClose, AUTO_CLOSE_MS);
      }
    } catch (err) {
      setError(err instanceof APIError ? err.message : t("errorGeneric"));
    } finally {
      setSubmitting(false);
    }
  }, [severity, type, description, actionTaken, workspaceId, recipientId, onLogged, handleClose, t, photos, uploadPhotos]);

  return (
    <BottomSheet
      open={open}
      onClose={requestClose}
      title={t("title")}
      closeLabel={t("close")}
      preventDismiss={preventDismiss}
    >
      {confirmDiscard && (
        <div role="alertdialog" aria-labelledby="incident-discard-title" className="space-y-4">
          <p id="incident-discard-title" className="text-lg font-semibold text-[var(--color-text)]">
            {t("discardTitle")}
          </p>
          <p className="text-base text-[var(--color-text-muted)]">{t("discardBody")}</p>
          <div className="flex gap-2">
            {/* Keep is first and focused: closing loses the report, so
                the safe choice is the default. */}
            <button
              type="button"
              autoFocus
              onClick={() => setConfirmDiscard(false)}
              className="btn-base btn-secondary flex-1 touch-target"
            >
              {t("discardKeep")}
            </button>
            <button
              type="button"
              onClick={handleClose}
              className="btn-base btn-danger flex-1 touch-target"
            >
              {t("discardConfirm")}
            </button>
          </div>
        </div>
      )}

      {!confirmDiscard && step === "severity" && (
        <div>
          <p className="mb-4 text-sm text-[var(--color-text-muted)]">
            {t("selectSeverity")}
          </p>
          <div className="flex flex-col gap-3">
            {SEVERITY_TILES.map(({ id, icon: Icon, labelKey, descKey, cls }) => (
              <button
                key={id}
                type="button"
                onClick={() => handleSeveritySelect(id)}
                className={cn(
                  "touch-target flex min-h-[64px] items-center gap-3 rounded-md border-2 p-4 text-left transition-[transform,background-color] duration-100 active:scale-[0.97]",
                  cls
                )}
              >
                <Icon size={28} aria-hidden="true" />
                <div className="flex flex-col">
                  <span className="text-base font-semibold">{t(labelKey)}</span>
                  <span className="text-sm opacity-80">{t(descKey)}</span>
                </div>
              </button>
            ))}
          </div>
        </div>
      )}

      {!confirmDiscard && step === "details" && severity && (
        <div className="space-y-5">
          {/* Chosen severity as a color-coded badge — the details step is
              otherwise monochrome, and the caregiver must always see WHAT
              urgency they are reporting while typing. Pairs icon + color +
              label (never color alone, same rule as the severity tiles). */}
          {(() => {
            const tile =
              SEVERITY_TILES.find((s) => s.id === severity) ?? SEVERITY_TILES[0];
            return (
              <div className="flex items-center justify-between gap-3">
                <span
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full border-2 px-3 py-1.5 text-sm font-semibold",
                    tile.cls
                  )}
                >
                  <tile.icon size={16} aria-hidden="true" />
                  {t(`severity.${severity}.label`)}
                </span>
                <button
                  type="button"
                  onClick={() => setStep("severity")}
                  className="text-sm font-medium text-[var(--color-accent)] touch-target"
                >
                  {t("changeSeverity")}
                </button>
              </div>
            );
          })()}

          <fieldset>
            <legend className="mb-2 text-base font-semibold text-[var(--color-text)]">
              {tIncidents("type")}
            </legend>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {INCIDENT_TYPES.map(({ id: tp, icon: Icon }) => {
                const selected = type === tp;
                return (
                  <button
                    key={tp}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setType(tp)}
                    className={cn(
                      // chip-sm keeps these at 56px (see globals.css — .chip
                      // alone is the 120px onboarding tile). chip-selected is
                      // the selected state that wins the cascade; a ring makes
                      // the choice unmistakable on a phone in daylight, where
                      // accent-soft vs white alone was too faint.
                      "chip chip-sm touch-target flex-row gap-2 text-sm font-semibold",
                      selected
                        ? "chip-selected text-[var(--color-accent-ink)] ring-2 ring-[var(--color-accent)] ring-offset-1"
                        : "text-[var(--color-text)]"
                    )}
                  >
                    <Icon
                      size={20}
                      className={selected ? "text-[var(--color-accent)]" : "text-[var(--color-text-muted)]"}
                      aria-hidden="true"
                    />
                    {tIncidents(`types.${tp}`)}
                  </button>
                );
              })}
            </div>
          </fieldset>

          <div>
            <label
              htmlFor="incident-description"
              className="mb-1 block text-base font-semibold text-[var(--color-text)]"
            >
              {tIncidents("description")}{" "}
              <span className="text-sm font-normal text-[var(--color-text-muted)]">
                ({t("min", { n: DESCRIPTION_MIN })})
              </span>
            </label>
            <textarea
              id="incident-description"
              rows={4}
              maxLength={DESCRIPTION_MAX}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t("descriptionPlaceholder")}
              className="input-base w-full resize-y py-3"
            />
            <p className="mt-1 text-right text-xs text-[var(--color-text-muted)]">
              {description.length}/{DESCRIPTION_MAX}
            </p>
          </div>

          <div>
            <label
              htmlFor="incident-action"
              className="mb-1 block text-base font-semibold text-[var(--color-text)]"
            >
              {t("actionTaken")}{" "}
              <span className="text-sm font-normal text-[var(--color-text-muted)]">
                ({t("optional")})
              </span>
            </label>
            <textarea
              id="incident-action"
              rows={2}
              maxLength={ACTION_MAX}
              value={actionTaken}
              onChange={(e) => setActionTaken(e.target.value)}
              placeholder={t("actionTakenPlaceholder")}
              className="input-base w-full resize-y py-3"
            />
          </div>

          {/* CGR-015: a photo of the fall, bruise or spill carries more
              than the 1000-char description ever could. Optional — an
              incident must never be blocked on attaching one. */}
          <PhotoRow
            photos={photos}
            disabled={submitting}
            onAdd={addPhotos}
            onRemove={removePhoto}
            label={t("addPhoto")}
            removeLabel={tCommon("removePhoto")}
            limitLabel={t("photoLimit", { max: PHOTO_MAX })}
            inputId="incident-photo-input"
          />

          {error && (
            <p role="alert" className="text-sm text-[var(--color-error-ink)]">
              {error}
            </p>
          )}

          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setStep("severity")}
              className="btn-base btn-secondary flex-1 touch-target"
            >
              {t("back")}
            </button>
            <button
              type="button"
              onClick={handleSubmit}
              disabled={submitting || !type || description.trim().length < DESCRIPTION_MIN}
              className="btn-base btn-primary flex-1 touch-target disabled:opacity-50"
            >
              {submitting ? t("submitting") : t("submit")}
            </button>
          </div>
        </div>
      )}

      {!confirmDiscard && step === "success" && (
        <div className="space-y-4 py-2">
          <div className="success-panel flex items-center gap-2 py-4" role="status">
            <span className="text-lg font-medium">{t("submitted")}</span>
          </div>

          {/* INC-003: WhatsApp handoff for high/emergency. Anchor (not
              button) so the wa.me deep link works with the OS app chooser;
              message text is built client-side in the caregiver's locale. */}
          {savedIncident && (
            <div className="space-y-3">
              <p className="text-base text-[var(--color-text)]">{t("sharePrompt")}</p>
              <a
                href={buildWhatsAppShareUrl(
                  t("shareMessage", {
                    type: tIncidents(`types.${savedIncident.type}`),
                    severity: tIncidents(`severities.${savedIncident.severity}`),
                    description: savedIncident.description,
                    action: savedIncident.action_taken || "-",
                  })
                )}
                target="_blank"
                rel="noopener noreferrer"
                className="btn-base touch-target flex w-full items-center justify-center gap-2 rounded-full bg-[var(--color-whatsapp)] text-base font-semibold text-[var(--color-whatsapp-ink)] hover:bg-[var(--color-whatsapp-hover)]"
              >
                <WhatsAppIcon size={24} aria-hidden="true" />
                <span>{t("shareWhatsApp")}</span>
              </a>
              <button
                type="button"
                onClick={handleClose}
                className="btn-base btn-secondary touch-target w-full"
              >
                {t("shareSkip")}
              </button>
            </div>
          )}
        </div>
      )}
    </BottomSheet>
  );
}
