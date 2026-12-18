"use client";

// The incident sheet (docs/design/incident-sheet.md, variant A "call first,
// report after", brand v2). One tap from "Catat insiden" on Hari Ini and the
// recipient page. Happy path: severity → type → Kirim laporan.

import { useCallback, useEffect, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import {
  Bandage,
  BriefcaseMedical,
  Brain,
  Check,
  ChevronLeft,
  CircleAlert,
  Ellipsis,
  HeartPulse,
  House,
  Info,
  Loader2,
  OctagonAlert,
  PersonStanding,
  Phone,
  TriangleAlert,
  WifiOff,
} from "lucide-react";
import { WhatsAppIcon } from "@/components/ui/WhatsAppIcon";
import { cn } from "@/lib/utils";
import { APIError, incidentApi, type Incident, type IncidentSeverity, type IncidentType } from "@/lib/api-client";
import { useSpeechInput } from "@/lib/use-speech-input";
import { BottomSheet } from "./BottomSheet";
import { PhotoRow, PHOTO_MAX, usePhotoAttachments } from "./photo-attachments";
import { CHIP_ON, MicButton, TimeRow, TimeStep, useWhen } from "./sheet-fields";
import { IncidentHealthCard, useIncidentHealthCard } from "./IncidentHealthCard";

interface IncidentSheetProps {
  /** Whether the sheet is open. Controlled by the parent. */
  open: boolean;
  onClose: () => void;
  recipientId: string;
  /** "untuk {name}" in the header and the success copy. */
  recipientName: string;
  workspaceId: string;
  /**
   * First name of the owner who gets the report, for "Rina (Pengelola) akan
   * melihatnya". Undefined when the reporter is the owner.
   */
  ownerName?: string;
  /** Called after a successful save so the parent can refresh the incident list. */
  onLogged?: (incident: Incident) => void;
}

// Build the WhatsApp share deep link for high/emergency incidents (INC-003).
// wa.me with a prefilled text opens the user's WhatsApp with the report ready
// to forward to the family group.
export function buildWhatsAppShareUrl(text: string): string {
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

// "healthCard": the recipient's health card inside the sheet, for High and
// Emergency reports (health-records.md §3.3). Everything typed stays.
type Step = "severity" | "help" | "details" | "time" | "discard" | "success" | "healthCard";

// Native notification for high/emergency incidents (INC-004): the local
// signal that the urgent report actually left the device. Falls back to a
// blocking alert() so the signal is never lost.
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

// Severity (INC-003, DESIGN.md §2.3): colour + icon + label + description,
// never colour alone. Only the emergency ring pulses.
const SEVERITIES: { id: IncidentSeverity; icon: typeof TriangleAlert; cls: string }[] = [
  { id: "low", icon: Info, cls: "border-sev-low bg-sev-low-soft text-sev-low-ink" },
  { id: "medium", icon: TriangleAlert, cls: "border-sev-medium bg-sev-medium-soft text-sev-medium-ink" },
  { id: "high", icon: CircleAlert, cls: "border-sev-high bg-sev-high-soft text-sev-high-ink" },
  {
    id: "emergency",
    icon: OctagonAlert,
    cls: "sev-emergency-ring border-sev-emergency bg-sev-emergency text-white hover:bg-sev-emergency-hover",
  },
];
const severityOf = (id: IncidentSeverity) => SEVERITIES.find((s) => s.id === id) ?? SEVERITIES[0];
const isUrgent = (s: IncidentSeverity | null) => s === "high" || s === "emergency";

const INCIDENT_TYPES: { id: IncidentType; icon: typeof TriangleAlert }[] = [
  { id: "fall", icon: PersonStanding },
  { id: "injury", icon: Bandage },
  { id: "medical", icon: BriefcaseMedical },
  { id: "behavioral", icon: Brain },
  { id: "environmental", icon: House },
  { id: "other", icon: Ellipsis },
];

// Mirrors domain.IncidentDescriptionMin / MinUrgent / Max: an urgent report
// is often written mid-crisis, so a few words are enough.
const DESCRIPTION_MIN = 20;
const DESCRIPTION_MIN_URGENT = 5;
const DESCRIPTION_MAX = 1000;
const ACTION_MAX = 500;
// How long the success message shows before a low/medium report closes.
const AUTO_CLOSE_MS = 1500;

// Indonesian emergency numbers (step 1b): ambulance, then general emergency.
const AMBULANCE_TEL = "tel:119";
const EMERGENCY_TEL = "tel:112";

const TYPE_TILE =
  "flex min-h-18 w-full flex-col items-center justify-center gap-1 rounded-md border-[1.5px] border-[var(--color-border-control)] bg-[var(--color-surface)] px-1 py-2 text-center text-base font-medium text-[var(--color-text)] transition-colors hover:bg-[var(--color-surface-hover)] disabled:opacity-60";

export function IncidentSheet({
  open,
  onClose,
  recipientId,
  recipientName,
  workspaceId,
  ownerName,
  onLogged,
}: IncidentSheetProps) {
  const t = useTranslations("incidentsheet");
  const tIncidents = useTranslations("incidents");
  const tCommon = useTranslations("common");
  const tHealth = useTranslations("health");
  const locale = useLocale();
  const healthCard = useIncidentHealthCard(workspaceId, recipientId);

  const [step, setStep] = useState<Step>("severity");
  // Where "Kapan?" and "Buang laporan?" return to.
  const [returnTo, setReturnTo] = useState<Step>("details");
  const [severity, setSeverity] = useState<IncidentSeverity | null>(null);
  const [type, setType] = useState<IncidentType | null>(null);
  const [description, setDescription] = useState("");
  const [actionTaken, setActionTaken] = useState("");
  const [tried, setTried] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [saved, setSaved] = useState<{ incident: Incident; time: string } | null>(null);
  const { photos, addPhotos, removePhoto, clearPhotos, uploadPhotos } = usePhotoAttachments();
  const when = useWhen();
  const speech = useSpeechInput(locale, (text) =>
    setDescription((prev) => (prev.trim() ? `${prev.trimEnd()} ${text}` : text).slice(0, DESCRIPTION_MAX))
  );
  const firstTypeTile = useRef<HTMLButtonElement | null>(null);
  // The low/medium auto-close; cleared on unmount so it never closes the next report.
  const autoCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (autoCloseTimer.current) clearTimeout(autoCloseTimer.current);
    },
    []
  );

  const urgent = isUrgent(severity);
  const minLength = urgent ? DESCRIPTION_MIN_URGENT : DESCRIPTION_MIN;
  const descLength = description.trim().length;
  const typeMissing = tried && !type;
  const descTooShort = tried && descLength < minLength;
  // A severity tap alone is one tap to redo, so it never asks (§3).
  const hasInput = type !== null || description.trim() !== "" || actionTaken.trim() !== "" || photos.length > 0;
  // An urgent report waiting to be shared must not vanish on a stray tap;
  // it is already saved, so the close button needs no confirmation.
  const urgentSent = step === "success" && saved !== null && isUrgent(saved.incident.severity);

  const close = useCallback(() => {
    if (autoCloseTimer.current) clearTimeout(autoCloseTimer.current);
    speech.stop();
    clearPhotos();
    onClose();
  }, [speech, clearPhotos, onClose]);

  // BottomSheet calls this for the close button, Escape and a tap outside.
  const requestClose = useCallback(() => {
    if (submitting) return;
    if (step === "help") return setStep("severity");
    if (step === "healthCard") return setStep("details");
    if (step === "time" || step === "discard") return setStep(returnTo);
    if (step === "details" && hasInput) {
      speech.stop();
      setReturnTo("details");
      setStep("discard");
      return;
    }
    close();
  }, [submitting, step, returnTo, hasInput, speech, close]);

  const pickSeverity = (s: IncidentSeverity) => {
    setSeverity(s);
    setFailed(null);
    setStep(s === "emergency" ? "help" : "details");
  };

  const submit = useCallback(async () => {
    if (!severity) return;
    setTried(true);
    if (!type) {
      firstTypeTile.current?.focus();
      return;
    }
    if (description.trim().length < minLength) return;
    speech.stop();
    setSubmitting(true);
    setFailed(null);
    const at = when.resolve();
    try {
      // CGR-015: photos upload first; a failure aborts the incident so a
      // "photo attached" promise is never silently broken.
      const photoUrls = photos.length > 0 ? await uploadPhotos(workspaceId) : undefined;
      const res = await incidentApi.create(workspaceId, recipientId, {
        type,
        severity,
        description: description.trim(),
        action_taken: actionTaken.trim() || undefined,
        photo_urls: photoUrls,
        occurred_at: at.toISOString(),
      });
      if (!res.data) throw new Error("empty response");
      onLogged?.(res.data);
      setSaved({ incident: res.data, time: when.clock(at) });
      setStep("success");
      if (isUrgent(severity)) {
        void notifyUrgent(t("urgentNotifyTitle"), t("urgentNotifyBody"));
      } else {
        autoCloseTimer.current = setTimeout(close, AUTO_CLOSE_MS);
      }
    } catch (err) {
      // A server rejection says why; anything else is most likely the network.
      setFailed(err instanceof APIError && err.status < 500 ? err.message : t("failedBody"));
    } finally {
      setSubmitting(false);
    }
  }, [severity, type, description, minLength, speech, when, photos, uploadPhotos, workspaceId, recipientId, actionTaken, onLogged, close, t]);

  // ---- header -------------------------------------------------------------

  const back = () => {
    if (step === "details") setStep("severity");
    else if (step === "time") setStep(returnTo);
    else if (step === "healthCard") setStep("details");
  };
  const showBack = step === "details" || step === "time" || step === "healthCard";
  const sentTitle = saved?.incident.severity === "emergency" ? t("sentEmergencyTitle") : t("sentTitle");
  const sentWho = ownerName ? t("sentNotified", { owner: ownerName }) : t("sentSelf", { name: recipientName });

  let title: string;
  let subtitle: string | undefined = t("forRecipient", { name: recipientName });
  if (step === "help") {
    title = t("helpTitle", { name: recipientName });
    subtitle = undefined;
  } else if (step === "time") {
    title = t("timeTitle");
    subtitle = t("timeSubtitle", { name: recipientName });
  } else if (step === "discard") {
    title = t("discardTitle");
    subtitle = undefined;
  } else if (step === "healthCard") {
    title = tHealth("cardTitle");
  } else if (urgentSent) {
    title = sentTitle;
    subtitle = sentWho;
  } else {
    title = t("title");
  }

  const leading = (
    <>
      {showBack && (
        <button
          type="button"
          onClick={back}
          aria-label={t("back")}
          data-testid="incident-back"
          className="touch-target -ml-3 flex shrink-0 items-center justify-center rounded-full text-[var(--color-text)]"
        >
          <ChevronLeft size={26} aria-hidden="true" />
        </button>
      )}
      {step === "help" ? (
        <OctagonAlert size={28} aria-hidden="true" className="shrink-0" />
      ) : urgentSent ? (
        <span
          aria-hidden="true"
          className="flex h-12 w-12 shrink-0 items-center justify-center rounded-md bg-[var(--color-success-soft)] text-[var(--color-success-ink)]"
        >
          <Check size={24} />
        </span>
      ) : step === "severity" || step === "details" ? (
        <span
          aria-hidden="true"
          className="flex h-12 w-12 shrink-0 items-center justify-center rounded-md bg-[var(--color-error-soft)] text-[var(--color-error-ink)]"
        >
          <TriangleAlert size={24} />
        </span>
      ) : null}
    </>
  );

  // ---- footer -------------------------------------------------------------

  let footer: React.ReactNode;
  if (step === "help") {
    footer = (
      <button
        type="button"
        onClick={() => setStep("details")}
        data-testid="incident-continue"
        className="btn-base btn-primary touch-target w-full text-base"
      >
        {t("continueReport")}
      </button>
    );
  } else if (step === "healthCard") {
    footer = (
      <button
        type="button"
        onClick={() => setStep("details")}
        data-testid="incident-health-back"
        className="btn-base btn-primary touch-target w-full text-base"
      >
        {tHealth("backToReport")}
      </button>
    );
  } else if (step === "details") {
    footer = (
      <button
        type="button"
        onClick={() => void submit()}
        disabled={submitting}
        aria-busy={submitting}
        data-testid="incident-submit"
        className="btn-base btn-danger touch-target w-full text-base"
      >
        {submitting && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
        <span className="truncate">
          {failed ? t("retry") : severity === "emergency" ? t("submitEmergency") : t("submit")}
        </span>
      </button>
    );
  }

  // ---- steps --------------------------------------------------------------

  const callButtons = (compact: boolean) => (
    <div className={cn("grid", compact ? "gap-2" : "gap-3")}>
      <a
        href={AMBULANCE_TEL}
        data-testid="incident-call-119"
        className={cn(
          "btn-base touch-target w-full bg-[var(--color-sev-emergency)] font-semibold text-white hover:bg-[var(--color-sev-emergency-hover)]",
          compact ? "text-base" : "min-h-18 text-xl"
        )}
      >
        <Phone size={compact ? 20 : 24} aria-hidden="true" />
        {t("call119")}
      </a>
      <a
        href={EMERGENCY_TEL}
        data-testid="incident-call-112"
        className={cn("btn-base btn-secondary touch-target w-full text-base", !compact && "min-h-16")}
      >
        <Phone size={20} aria-hidden="true" />
        {t("call112")}
      </a>
    </div>
  );

  let body: React.ReactNode;
  if (step === "severity") {
    body = (
      <div className="pb-1">
        <p id="incident-severity-label" className="mb-3 text-base font-semibold text-[var(--color-text)]">
          {t("howSerious")}
        </p>
        <div role="group" aria-labelledby="incident-severity-label" className="flex flex-col gap-2.5">
          {SEVERITIES.map(({ id, icon: Icon, cls }) => (
            <button
              key={id}
              type="button"
              onClick={() => pickSeverity(id)}
              data-testid={`incident-severity-${id}`}
              className={cn(
                "flex min-h-18 w-full items-center gap-3 rounded-md border-2 px-4 py-2 text-left transition-transform duration-100 active:scale-[0.97]",
                id === "emergency" && "mt-1",
                cls
              )}
            >
              <Icon size={28} aria-hidden="true" className="shrink-0" />
              <span className="flex flex-col">
                <span className="text-lg font-semibold">{t(`severity.${id}.label`)}</span>
                <span className="text-base">{t(`severity.${id}.desc`)}</span>
              </span>
            </button>
          ))}
        </div>
      </div>
    );
  } else if (step === "help") {
    body = (
      <div className="space-y-4 pb-1">
        {/* Continues the red header band (§2 step 1b). */}
        <p className="-mx-5 -mt-2 bg-[var(--color-sev-emergency)] px-5 pb-5 font-heading text-2xl leading-tight font-semibold text-white sm:-mx-6 sm:px-6">
          {t("helpHeadline")}
        </p>
        {callButtons(false)}
        <p className="text-base text-[var(--color-text-muted)]">{t("helpNote")}</p>
      </div>
    );
  } else if (step === "healthCard") {
    body = <IncidentHealthCard state={healthCard.state} onRetry={() => void healthCard.load()} />;
  } else if (step === "time") {
    body = <TimeStep when={when} onDone={() => setStep(returnTo)} testId="incident-time-step" />;
  } else if (step === "discard") {
    body = (
      <div role="alertdialog" aria-labelledby="incident-discard-body" className="space-y-4 pb-1 text-center">
        <span
          aria-hidden="true"
          className="mx-auto flex h-12 w-12 items-center justify-center rounded-md bg-[var(--color-warning-soft)] text-[var(--color-warning-ink)]"
        >
          <TriangleAlert size={24} />
        </span>
        <p id="incident-discard-body" className="text-base text-[var(--color-text-muted)]">
          {t("discardBody")}
        </p>
        <div className="grid gap-3">
          {/* Keep is first and focused: closing loses the report. */}
          <button
            type="button"
            autoFocus
            onClick={() => setStep(returnTo)}
            data-testid="incident-discard-keep"
            className="btn-base btn-primary touch-target w-full text-base"
          >
            {t("discardKeep")}
          </button>
          <button
            type="button"
            onClick={close}
            data-testid="incident-discard-confirm"
            className="btn-base touch-target w-full border-[1.5px]! border-[var(--color-error)]! bg-[var(--color-surface)] text-base text-[var(--color-error-ink)] hover:bg-[var(--color-error-soft)]"
          >
            {t("discardConfirm")}
          </button>
        </div>
      </div>
    );
  } else if (step === "success" && saved) {
    const { incident, time } = saved;
    const summary = t("sentSummary", {
      type: tIncidents(`types.${incident.type}`),
      level: t(`severity.${incident.severity}.label`),
      time,
    });
    if (urgentSent) {
      const sev = severityOf(incident.severity);
      body = (
        <div role="alert" aria-live="assertive" className="space-y-4 pb-1" data-testid="incident-sent">
          <div className="card space-y-2 p-4!">
            <span
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border-2 px-3 py-1 text-base font-semibold",
                sev.cls.replace("sev-emergency-ring", "")
              )}
            >
              <sev.icon size={16} aria-hidden="true" />
              {t(`severity.${incident.severity}.label`)}
            </span>
            <p className="text-base font-semibold text-[var(--color-text)]">
              {t("sentCardTitle", { type: tIncidents(`types.${incident.type}`), name: recipientName, time })}
            </p>
            <p className="text-base wrap-anywhere text-[var(--color-text-muted)]">{incident.description}</p>
          </div>
          <p className="text-base font-semibold text-[var(--color-text)]">{t("sharePrompt")}</p>
          {/* An anchor so the wa.me deep link works with the OS app chooser. */}
          <a
            href={buildWhatsAppShareUrl(
              t("shareMessage", {
                type: tIncidents(`types.${incident.type}`),
                severity: tIncidents(`severities.${incident.severity}`),
                description: incident.description,
                action: incident.action_taken || "-",
              })
            )}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="incident-share-whatsapp"
            className="btn-base touch-target w-full bg-[var(--color-whatsapp)] text-base font-semibold text-[var(--color-whatsapp-ink)] hover:bg-[var(--color-whatsapp-hover)]"
          >
            <WhatsAppIcon size={24} aria-hidden="true" />
            <span>{t("shareWhatsApp")}</span>
          </a>
          <button
            type="button"
            onClick={close}
            data-testid="incident-done"
            className="btn-base btn-secondary touch-target w-full text-base"
          >
            {t("shareSkip")}
          </button>
        </div>
      );
    } else {
      body = (
        <div role="status" className="space-y-3 pt-2 pb-4 text-center" data-testid="incident-sent">
          <span
            aria-hidden="true"
            className="mx-auto flex h-18 w-18 items-center justify-center rounded-full bg-[var(--color-success-soft)] text-[var(--color-success-ink)]"
          >
            <Check size={36} />
          </span>
          <p className="font-heading text-xl font-semibold text-[var(--color-text)]">{t("sentTitle")}</p>
          <p className="text-base text-[var(--color-text-muted)]">
            {summary}.{" "}
            {ownerName
              ? t("sentOwner", { owner: ownerName, name: recipientName })
              : t("sentSelf", { name: recipientName })}
          </p>
          <p className="text-base text-[var(--color-text-muted)]">{t("autoClose")}</p>
        </div>
      );
    }
  } else if (severity) {
    const sev = severityOf(severity);
    body = (
      <div className="space-y-5 pb-1">
        {failed && (
          <div
            role="alert"
            data-testid="incident-failed"
            className="space-y-3 rounded-md bg-[var(--color-error-soft)] px-4 py-3 text-base text-[var(--color-error-ink)]"
          >
            <p className="flex gap-3">
              <WifiOff size={20} aria-hidden="true" className="mt-0.5 shrink-0" />
              <span>
                <strong className="block font-semibold">{t("failedTitle")}</strong>
                {failed}
              </span>
            </p>
            {severity === "emergency" && callButtons(true)}
          </div>
        )}

        <div className="flex items-center justify-between gap-3">
          <span
            data-testid="incident-severity-pill"
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full border-2 px-3 py-1.5 text-base font-semibold",
              sev.cls.replace("sev-emergency-ring", "")
            )}
          >
            <sev.icon size={18} aria-hidden="true" />
            {t(`severity.${severity}.label`)}
          </span>
          <button
            type="button"
            onClick={() => setStep("severity")}
            disabled={submitting}
            className="touch-target px-2 text-base font-semibold text-[var(--color-accent)]"
          >
            {t("changeSeverity")}
          </button>
        </div>

        {urgent && (
          <button
            type="button"
            onClick={() => {
              speech.stop();
              setStep("healthCard");
              void healthCard.load();
            }}
            disabled={submitting}
            data-testid="incident-open-health-card"
            className="btn-base btn-secondary touch-target w-full text-base"
          >
            <HeartPulse size={20} aria-hidden="true" />
            {tHealth("openCard")}
          </button>
        )}

        <fieldset aria-describedby={typeMissing ? "incident-type-error" : undefined}>
          <legend className="mb-2 text-base font-semibold text-[var(--color-text)]">{t("whatHappened")}</legend>
          {typeMissing && (
            <p id="incident-type-error" role="alert" className="mb-2 flex items-center gap-2 text-base text-[var(--color-error-ink)]">
              <TriangleAlert size={18} aria-hidden="true" className="shrink-0" />
              {t("pickType")}
            </p>
          )}
          <div
            className={cn(
              "grid grid-cols-3 gap-2",
              typeMissing && "rounded-lg outline-2 outline-offset-4 outline-[var(--color-error)]"
            )}
          >
            {INCIDENT_TYPES.map(({ id, icon: Icon }, i) => {
              const on = type === id;
              return (
                <button
                  key={id}
                  ref={i === 0 ? firstTypeTile : undefined}
                  type="button"
                  aria-pressed={on}
                  disabled={submitting}
                  onClick={() => setType(id)}
                  data-testid={`incident-type-${id}`}
                  className={cn(TYPE_TILE, on && CHIP_ON)}
                >
                  <Icon size={22} aria-hidden="true" />
                  <span className="leading-tight wrap-anywhere">{tIncidents(`types.${id}`)}</span>
                </button>
              );
            })}
          </div>
        </fieldset>

        <div>
          <label htmlFor="incident-description" className="mb-2 block text-base font-semibold text-[var(--color-text)]">
            {urgent ? t("describeShort") : t("describe")}
          </label>
          <div className="relative">
            <textarea
              id="incident-description"
              rows={4}
              maxLength={DESCRIPTION_MAX}
              value={description}
              disabled={submitting}
              onChange={(e) => setDescription(e.target.value)}
              aria-invalid={descTooShort}
              aria-describedby="incident-description-help"
              className={cn(
                "input-base h-auto! w-full resize-none py-3!",
                speech.supported && "pr-14!",
                descTooShort && "border-2! border-[color:var(--color-error)]!"
              )}
            />
            <MicButton speech={speech} testId="incident-mic" />
          </div>
          {descTooShort ? (
            <p id="incident-description-help" role="alert" className="mt-2 flex gap-2 text-base text-[var(--color-error-ink)]">
              <TriangleAlert size={18} aria-hidden="true" className="mt-0.5 shrink-0" />
              {t("tooShort", { min: minLength, n: descLength })}
            </p>
          ) : (
            <p id="incident-description-help" className="mt-2 text-base text-[var(--color-text-muted)]">
              {t("minHelper", { min: minLength })}
            </p>
          )}
        </div>

        <div>
          <label htmlFor="incident-action" className="mb-2 block text-base font-semibold text-[var(--color-text)]">
            {t("actionLabel")}
          </label>
          <textarea
            id="incident-action"
            rows={2}
            maxLength={ACTION_MAX}
            value={actionTaken}
            disabled={submitting}
            onChange={(e) => setActionTaken(e.target.value)}
            className="input-base h-auto! w-full resize-none py-3!"
          />
        </div>

        <div>
          <p className="text-base font-semibold text-[var(--color-text)]">{t("photoLabel")}</p>
          {/* CGR-015: optional; an incident is never blocked on a photo. */}
          <PhotoRow
            photos={photos}
            disabled={submitting}
            onAdd={addPhotos}
            onRemove={removePhoto}
            label={t("addPhoto")}
            removeLabel={tCommon("removePhoto")}
            limitLabel={t("photoCount", { count: photos.length, max: PHOTO_MAX })}
            inputId="incident-photo-input"
          />
        </div>

        <TimeRow
          when={when}
          label={t("timeLabel")}
          onOpen={() => {
            setReturnTo("details");
            setStep("time");
          }}
          disabled={submitting}
          testId="incident-time-row"
        />
      </div>
    );
  }

  return (
    <BottomSheet
      open={open}
      onClose={requestClose}
      title={title}
      subtitle={subtitle}
      leading={leading}
      footer={footer}
      tone={step === "help" ? "emergency" : "default"}
      closeLabel={t("close")}
      preventDismiss={urgentSent}
    >
      {body}
    </BottomSheet>
  );
}
