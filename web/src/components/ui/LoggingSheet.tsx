"use client";

// The logging sheet (docs/design/logging-sheet.md, variant B "pick, then
// Simpan", brand v2 §0). A tile opens it on one category's options; "Catat
// kegiatan" opens it on the category picker. Picking an option only selects
// it: the pinned "Simpan {option}" footer saves.

import { useCallback, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Check, ChevronLeft, Clock, Loader2, Mic, TriangleAlert, WifiOff } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { type LogCategory, type Module, VITAL_SPECS } from "@/lib/constants.generated";
import { LOG_SUBCATEGORIES, type LogSubcategory } from "@/lib/log-subcategories";
import { recipientApi, APIError } from "@/lib/api-client";
import { buildBackfillOptions, type BackfillOption } from "@/lib/backfill";
import { formatClock } from "@/lib/format-time";
import { useSpeechInput } from "@/lib/use-speech-input";
import type { AlreadyLogged } from "@/lib/already-logged";
import { categoryStyle } from "./CategoryIcon";
import { CategoryGrid } from "./CategoryGrid";
import { PhotoRow, PHOTO_MAX, usePhotoAttachments } from "./photo-attachments";
import { BottomSheet } from "./BottomSheet";

interface LoggingSheetProps {
  /** Whether the sheet is open. Controlled by the parent (e.g. a FAB). */
  open: boolean;
  onClose: () => void;
  recipientId: string;
  /** Shown as "untuk {name}" under the title. */
  recipientName: string;
  workspaceId: string;
  /** The recipient's enabled modules: the category picker offers only these. */
  modules: readonly Module[];
  /** Called after a successful save with the logged category. */
  onLogged?: (category: LogCategory) => void;
  /**
   * Open straight on this category's options (a quick-log tile on the home
   * screen) instead of the category picker. Read once on mount: the parent
   * remounts the sheet (a new `key`) for each opening.
   */
  initialCategory?: LogCategory;
  /** Today's latest entry by someone else, per category the banner covers. */
  alreadyLogged?: Partial<Record<LogCategory, AlreadyLogged>>;
}

type Step = "category" | "options" | "vital" | "time" | "discard";

const NOTE_MAX = 500;
// The counter appears from 80% of the limit (spec §5.6).
const NOTE_COUNTER_FROM = Math.floor(NOTE_MAX * 0.8);
// "Jam tepat" shows the last three hours; "Lebih awal" shows the rest of today.
const SLOTS_SHOWN = 6;
const SLOTS_ALL = 48;
// The shake on "Simpan" with nothing picked (DESIGN.md §7); matches --animate-shake.
const SHAKE_MS = 400;

// Option chip (DESIGN.md §8.3). Selected = accent-soft fill + 2px accent
// border + check icon + 600 weight: three signals, never colour alone.
const CHIP =
  "touch-target flex w-full items-center justify-center gap-1.5 rounded-md border-[1.5px] border-[var(--color-border-control)] bg-[var(--color-surface)] px-3 text-center text-base font-medium text-[var(--color-text)] transition-colors hover:bg-[var(--color-surface-hover)] disabled:opacity-60";
const CHIP_ON =
  "border-2 border-[var(--color-accent)] bg-[var(--color-accent-soft)] font-semibold text-[var(--color-accent-ink)] hover:bg-[var(--color-accent-soft)]";

// Categories logged as free text rather than an option. A note needs text;
// learning and therapy have no options, so text is offered but optional.
const TEXT_CATEGORIES = ["note", "learning", "therapy"] as const satisfies readonly LogCategory[];
type TextCategory = (typeof TEXT_CATEGORIES)[number];
const isTextCategory = (c: LogCategory | null): c is TextCategory =>
  c !== null && (TEXT_CATEGORIES as readonly string[]).includes(c);

// A typical reading per vital field, shown in the range error ("Contoh: 37,8").
const VITAL_EXAMPLES: Record<string, Record<string, number>> = {
  temperature: { value: 37.8 },
  blood_pressure: { systolic: 120, diastolic: 80 },
  spo2: { value: 98 },
  weight: { value: 12.5 },
};

type VitalSpec = (typeof VITAL_SPECS)[keyof typeof VITAL_SPECS];

/** "37,8" or "37.8" → 37.8; NaN for blank or non-numeric text. */
function parseDecimal(raw: string): number {
  const text = raw.trim().replace(",", ".");
  return text === "" ? NaN : Number(text);
}

/** The phone's own zone: the backfill choices are built from its clock. */
function deviceTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export function LoggingSheet({
  open,
  onClose,
  recipientId,
  recipientName,
  workspaceId,
  modules,
  onLogged,
  initialCategory,
  alreadyLogged,
}: LoggingSheetProps) {
  const t = useTranslations("logging");
  const tCommon = useTranslations("common");
  const tCategories = useTranslations("reports.categories");
  const tSubcategories = useTranslations("logging.subcategories");
  const tVitalFields = useTranslations("logging.vitalFields");
  const locale = useLocale();

  const [step, setStep] = useState<Step>(initialCategory ? "options" : "category");
  // Where "Kapan?" and "Buang catatan ini?" return to.
  const [returnTo, setReturnTo] = useState<Step>("options");
  const [category, setCategory] = useState<LogCategory | null>(initialCategory ?? null);
  const [selected, setSelected] = useState<LogSubcategory | undefined>(undefined);
  const [noteText, setNoteText] = useState("");
  const [vitalValues, setVitalValues] = useState<Record<string, string>>({});
  const [vitalTried, setVitalTried] = useState(false);
  // undefined = "Sekarang": the save takes the time of the tap.
  const [occurredAt, setOccurredAt] = useState<BackfillOption | undefined>(undefined);
  const [moreSlots, setMoreSlots] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [shaking, setShaking] = useState(false);
  const { photos, addPhotos, removePhoto, clearPhotos, uploadPhotos } = usePhotoAttachments();

  // Taken once per opening: the sheet is remounted for each one.
  const [openedAt] = useState(() => new Date());
  const [timezone] = useState(deviceTimezone);
  const clock = useCallback((d: Date) => formatClock(d.toISOString(), locale, timezone), [locale, timezone]);
  const backfill = useMemo(
    () => buildBackfillOptions(openedAt, moreSlots ? SLOTS_ALL : SLOTS_SHOWN),
    [openedAt, moreSlots]
  );

  const speech = useSpeechInput(locale, (text) =>
    setNoteText((prev) => (prev.trim() ? `${prev.trimEnd()} ${text}` : text).slice(0, NOTE_MAX))
  );

  const subcategories = category ? LOG_SUBCATEGORIES[category] ?? [] : [];
  const vitalSpec: VitalSpec | undefined = selected ? VITAL_SPECS[selected] : undefined;
  const banner = category ? alreadyLogged?.[category] : undefined;
  // A typed note or a picked photo must not vanish on a stray tap; an option
  // pick alone is one tap to redo, so it doesn't ask (spec §3).
  const hasUnsavedInput = noteText.trim() !== "" || photos.length > 0;

  const optionLabel = (sub: string) => tSubcategories(`${category}.${sub}` as Parameters<typeof tSubcategories>[0]);
  // What the save is called: "Makan siang", "Suhu Tubuh", or the category for free text.
  const savingWhat = selected ? optionLabel(selected) : category ? tCategories(category) : "";
  const timeLabel = occurredAt
    ? occurredAt.kind === "block"
      ? t("timeBlock", { block: t(`backfillBlocks.${occurredAt.key}`), time: clock(occurredAt.date) })
      : clock(occurredAt.date)
    : t("timeNow", { time: clock(openedAt) });

  const close = useCallback(() => {
    speech.stop();
    clearPhotos();
    onClose();
  }, [speech, clearPhotos, onClose]);

  // BottomSheet calls this for the close button, Escape and a tap outside.
  const requestClose = useCallback(() => {
    if (step === "discard") {
      setStep(returnTo);
      return;
    }
    if (hasUnsavedInput && !submitting) {
      speech.stop();
      setReturnTo(step);
      setStep("discard");
      return;
    }
    if (!submitting) close();
  }, [step, returnTo, hasUnsavedInput, submitting, speech, close]);

  const shake = useCallback((message: string) => {
    setHint(message);
    setShaking(true);
    setTimeout(() => setShaking(false), SHAKE_MS);
  }, []);

  const save = useCallback(async () => {
    if (!category) return;
    let vitals: Record<string, number> | undefined;
    if (vitalSpec) {
      vitals = parseVitalValues(vitalSpec, vitalValues);
      if (!vitals) {
        setVitalTried(true);
        return;
      }
    } else if (subcategories.length > 0 && !selected) {
      shake(t("pickFirst"));
      return;
    } else if (category === "note" && noteText.trim() === "") {
      shake(t("writeFirst"));
      return;
    }
    speech.stop();
    setHint(null);
    setFailed(null);
    setSubmitting(true);
    const when = occurredAt?.date ?? new Date();
    try {
      // CGR-008: photos upload first; a failure aborts the entry so a
      // "photo attached" promise is never silently broken.
      const photoUrls = photos.length > 0 ? await uploadPhotos(workspaceId) : undefined;
      await recipientApi.createEntry(workspaceId, recipientId, {
        category,
        subcategory: selected,
        value_text: noteText.trim() || undefined,
        value_json: vitals,
        photo_urls: photoUrls,
        occurred_at: when.toISOString(),
      });
      toast.success(t("savedToast", { what: savingWhat, time: clock(when) }));
      onLogged?.(category);
      close();
    } catch (err) {
      // A server rejection says why; anything else is most likely the network.
      setFailed(err instanceof APIError && err.status < 500 ? err.message : t("failedBody"));
      setSubmitting(false);
    }
  }, [shake, category, vitalSpec, vitalValues, subcategories.length, selected, noteText, occurredAt, photos, uploadPhotos, workspaceId, recipientId, savingWhat, clock, onLogged, close, speech, t]);

  const pickCategory = (cat: LogCategory) => {
    setCategory(cat);
    setSelected(undefined);
    setVitalValues({});
    setHint(null);
    setFailed(null);
    setStep("options");
  };

  const pickOption = (sub: LogSubcategory) => {
    setSelected(sub);
    setHint(null);
    if (VITAL_SPECS[sub]) {
      // A health record without a number is worse than none (CGR-009).
      setVitalValues({});
      setVitalTried(false);
      setStep("vital");
    }
  };

  const openTime = () => {
    setReturnTo(step);
    setStep("time");
  };

  const pickTime = (opt: BackfillOption | undefined) => {
    setOccurredAt(opt);
    setStep(returnTo);
  };

  const back = () => {
    if (step === "time") setStep(returnTo);
    else if (step === "vital") {
      setSelected(undefined);
      setStep("options");
    } else setStep("category");
  };

  // ---- header -------------------------------------------------------------

  const style = category ? categoryStyle(category) : undefined;
  const showBack = step === "time" || step === "vital" || (step === "options" && !initialCategory);
  const leading =
    step === "discard" ? undefined : (
      <>
        {showBack && (
          <button
            type="button"
            onClick={back}
            aria-label={t("back")}
            data-testid="logging-back"
            className="touch-target -ml-3 flex shrink-0 items-center justify-center rounded-full text-[var(--color-text)]"
          >
            <ChevronLeft size={26} aria-hidden="true" />
          </button>
        )}
        {style && step !== "time" && step !== "category" && (
          <span
            aria-hidden="true"
            className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-md ${style.soft} ${style.ink}`}
          >
            <style.icon size={24} />
          </span>
        )}
      </>
    );

  const title =
    step === "category"
      ? t("title")
      : step === "time"
        ? t("timeTitle")
        : step === "discard"
          ? t("discardTitle")
          : step === "vital" && selected
            ? optionLabel(selected)
            : tCategories(category!);
  const subtitle =
    step === "discard"
      ? undefined
      : step === "time"
        ? t("timeSubtitle", { category: tCategories(category!), name: recipientName })
        : t("forRecipient", { name: recipientName });

  // ---- footer -------------------------------------------------------------

  const saveLabel = failed
    ? t("retry")
    : step === "vital" || selected
      ? t("saveWhat", { what: savingWhat })
      : category === "note"
        ? t("noteSave")
        : t("save");
  const footer =
    step === "options" || step === "vital" ? (
      <div>
        {hint && (
          <p role="alert" className="mb-2 flex items-center gap-2 text-base font-medium text-[var(--color-error-ink)]">
            <TriangleAlert size={18} aria-hidden="true" className="shrink-0" />
            {hint}
          </p>
        )}
        <button
          type="button"
          onClick={() => void save()}
          aria-busy={submitting}
          disabled={submitting}
          data-testid="logging-save"
          className="btn-base btn-primary touch-target w-full text-base"
        >
          {submitting && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
          <span className="truncate">{saveLabel}</span>
        </button>
      </div>
    ) : undefined;

  // ---- shared blocks ------------------------------------------------------

  const timeRow = (
    <button
      type="button"
      onClick={openTime}
      disabled={submitting}
      data-testid="logging-time-row"
      className="touch-target flex w-full items-center gap-3 rounded-md bg-[var(--color-bg)] px-4 text-left text-base text-[var(--color-text)]"
    >
      <Clock size={20} aria-hidden="true" className="shrink-0 text-[var(--color-text-muted)]" />
      <span className="min-w-0 flex-1">
        {t("timeLabel")} <strong className="font-semibold tabular-nums">{timeLabel}</strong>
      </span>
      <span className="font-semibold text-[var(--color-accent)]">{t("timeChange")}</span>
    </button>
  );

  const alreadyLoggedBanner = banner && (
    <div
      role="status"
      data-testid="already-logged"
      className="flex gap-3 rounded-md bg-[var(--color-warning-soft)] px-4 py-3 text-base text-[var(--color-warning-ink)]"
    >
      <TriangleAlert size={20} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--color-warning)]" />
      <p>
        <strong className="block font-semibold">{t("alreadyLoggedTitle")}</strong>
        {t("alreadyLoggedBody", {
          what: banner.subcategory ? `${optionLabel(banner.subcategory)} · ` : "",
          time: banner.time,
          name: banner.name,
          role: t(banner.role === "owner" ? "roleOwner" : "roleCaregiver"),
        })}
      </p>
    </div>
  );

  const failedBanner = failed && (
    <div
      role="alert"
      data-testid="logging-failed"
      className="flex gap-3 rounded-md bg-[var(--color-error-soft)] px-4 py-3 text-base text-[var(--color-error-ink)]"
    >
      <WifiOff size={20} aria-hidden="true" className="mt-0.5 shrink-0" />
      <p>
        <strong className="block font-semibold">{t("failedTitle", { what: savingWhat })}</strong>
        {failed} {t("failedKept")}
      </p>
    </div>
  );

  const textCategory = isTextCategory(category);
  const noteField = (
    <div>
      <label htmlFor="logging-note" className="mb-2 block text-base font-semibold text-[var(--color-text)]">
        {textCategory ? t(`textQuestion.${category}`) : t("noteLabel")}
      </label>
      <div className="relative">
        <textarea
          id="logging-note"
          rows={textCategory ? 4 : 2}
          maxLength={NOTE_MAX}
          value={noteText}
          disabled={submitting}
          onChange={(e) => {
            setNoteText(e.target.value);
            setHint(null);
          }}
          placeholder={t("notePlaceholder")}
          className={cn("input-base h-auto! w-full resize-none py-3!", speech.supported && "pr-14!")}
        />
        {speech.supported && (
          <button
            type="button"
            onClick={speech.listening ? speech.stop : speech.start}
            aria-pressed={speech.listening}
            aria-label={t(speech.listening ? "micStop" : "micStart")}
            data-testid="logging-mic"
            className={cn(
              "touch-target absolute right-0 bottom-0 flex items-center justify-center rounded-full",
              speech.listening ? "text-[var(--color-error-ink)]" : "text-[var(--color-accent)]"
            )}
          >
            <Mic size={22} aria-hidden="true" className={speech.listening ? "animate-pulse" : undefined} />
          </button>
        )}
      </div>
      {noteText.length >= NOTE_COUNTER_FROM && (
        <p className="mt-1 text-right text-base tabular-nums text-[var(--color-text-muted)]">
          {noteText.length}/{NOTE_MAX}
        </p>
      )}
    </div>
  );

  const photoRow = (
    <PhotoRow
      photos={photos}
      disabled={submitting}
      onAdd={addPhotos}
      onRemove={removePhoto}
      label={t("addPhoto")}
      removeLabel={tCommon("removePhoto")}
      limitLabel={t("photoCount", { count: photos.length, max: PHOTO_MAX })}
      inputId="logging-photo-input"
    />
  );

  // ---- steps --------------------------------------------------------------

  let body: React.ReactNode;
  if (step === "category") {
    body = <CategoryGrid onSelect={pickCategory} modules={modules} />;
  } else if (step === "discard") {
    body = (
      <div role="alertdialog" aria-labelledby="logging-discard-body" className="space-y-4 pb-1 text-center">
        <span
          aria-hidden="true"
          className="mx-auto flex h-12 w-12 items-center justify-center rounded-md bg-[var(--color-warning-soft)] text-[var(--color-warning-ink)]"
        >
          <TriangleAlert size={24} />
        </span>
        <p id="logging-discard-body" className="text-base text-[var(--color-text-muted)]">
          {t("discardBody", { text: noteText.trim() ? "yes" : "no", photos: photos.length })}
        </p>
        <div className="grid gap-3">
          <button
            type="button"
            autoFocus
            onClick={() => setStep(returnTo)}
            data-testid="logging-discard-keep"
            className="btn-base btn-primary touch-target w-full text-base"
          >
            {t("discardKeep")}
          </button>
          <button
            type="button"
            onClick={close}
            data-testid="logging-discard-confirm"
            className="btn-base touch-target w-full border-[1.5px]! border-[var(--color-error)]! bg-[var(--color-surface)] text-base text-[var(--color-error-ink)] hover:bg-[var(--color-error-soft)]"
          >
            {t("discardConfirm")}
          </button>
        </div>
      </div>
    );
  } else if (step === "time") {
    const chip = (key: string, label: string, on: boolean, onClick: () => void) => (
      <button
        key={key}
        type="button"
        onClick={onClick}
        aria-pressed={on}
        className={cn(CHIP, "tabular-nums", on && CHIP_ON)}
      >
        {on && <Check size={18} aria-hidden="true" />}
        {label}
      </button>
    );
    body = (
      <div className="space-y-4 pb-1" data-testid="logging-time-step">
        {chip("now", t("timeNow", { time: clock(openedAt) }), !occurredAt, () => pickTime(undefined))}
        {backfill.blocks.length > 0 && (
          <div>
            <p className="mb-2 text-base font-semibold text-[var(--color-text)]">{t("timeApprox")}</p>
            <div className="grid grid-cols-3 gap-3">
              {backfill.blocks.map((opt) =>
                chip(opt.key, t(`backfillBlocks.${opt.key}`), occurredAt?.key === opt.key, () => pickTime(opt))
              )}
            </div>
          </div>
        )}
        {backfill.slots.length > 0 && (
          <div>
            <p className="mb-2 text-base font-semibold text-[var(--color-text)]">{t("timeExact")}</p>
            <div className="grid grid-cols-3 gap-3">
              {backfill.slots.map((opt) =>
                chip(opt.key, clock(opt.date), occurredAt?.key === opt.key, () => pickTime(opt))
              )}
            </div>
            {!moreSlots && backfill.slots.length === SLOTS_SHOWN && (
              <button
                type="button"
                onClick={() => setMoreSlots(true)}
                className="btn-base btn-secondary touch-target mt-3 w-full text-base"
              >
                {t("timeEarlier")}
              </button>
            )}
          </div>
        )}
      </div>
    );
  } else if (step === "vital" && vitalSpec && selected) {
    const fmt = new Intl.NumberFormat(locale === "en" ? "en-US" : "id-ID");
    const systolic = parseDecimal(vitalValues.systolic ?? "");
    const diastolic = parseDecimal(vitalValues.diastolic ?? "");
    const bpOrderWrong = Number.isFinite(systolic) && Number.isFinite(diastolic) && systolic <= diastolic;
    body = (
      <div className="space-y-4 pb-1">
        {failedBanner}
        {timeRow}
        {vitalSpec.fields.map((field) => {
          const raw = vitalValues[field] ?? "";
          const value = parseDecimal(raw);
          const min = vitalSpec.min[field] ?? Number.NEGATIVE_INFINITY;
          const max = vitalSpec.max[field] ?? Number.POSITIVE_INFINITY;
          const example = fmt.format(VITAL_EXAMPLES[selected]?.[field] ?? min);
          const outOfRange = Number.isFinite(value) && (value < min || value > max);
          const invalid = outOfRange || (vitalTried && !Number.isFinite(value));
          const name = vitalSpec.fields.length > 1 ? tVitalFields(field) : optionLabel(selected);
          return (
            <div key={field}>
              <label htmlFor={`vital-${field}`} className="mb-2 block text-base font-semibold text-[var(--color-text)]">
                {tVitalFields(field)} ({vitalSpec.unit})
              </label>
              <div className="relative">
                <input
                  id={`vital-${field}`}
                  type="text"
                  inputMode="decimal"
                  autoComplete="off"
                  autoFocus={field === vitalSpec.fields[0]}
                  value={raw}
                  disabled={submitting}
                  onChange={(e) => setVitalValues((prev) => ({ ...prev, [field]: e.target.value }))}
                  aria-invalid={invalid}
                  aria-describedby={invalid ? `vital-${field}-error` : undefined}
                  className={cn(
                    "input-base h-18! w-full pr-20! text-[28px]! font-semibold tabular-nums",
                    invalid && "border-2! border-[color:var(--color-error)]!"
                  )}
                />
                <span
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 right-4 -translate-y-1/2 text-lg text-[var(--color-text-muted)]"
                >
                  {vitalSpec.unit}
                </span>
              </div>
              {invalid && (
                <p id={`vital-${field}-error`} role="alert" className="mt-2 flex gap-2 text-base text-[var(--color-error-ink)]">
                  <TriangleAlert size={18} aria-hidden="true" className="mt-0.5 shrink-0" />
                  {outOfRange
                    ? t("vitalRangeError", { vital: name, min: fmt.format(min), max: fmt.format(max), unit: vitalSpec.unit, example })
                    : t("vitalMissing", { example })}
                </p>
              )}
            </div>
          );
        })}
        {bpOrderWrong && (
          <p role="alert" className="flex gap-2 text-base text-[var(--color-error-ink)]">
            <TriangleAlert size={18} aria-hidden="true" className="mt-0.5 shrink-0" />
            {t("vitalBpOrder")}
          </p>
        )}
      </div>
    );
  } else {
    body = (
      <div className="space-y-4 pb-1">
        {failedBanner}
        {alreadyLoggedBanner}
        {timeRow}
        {subcategories.length > 0 && (
          <div
            role="group"
            aria-label={tCategories(category!)}
            className={cn("grid grid-cols-2 gap-3 sm:grid-cols-3", shaking && "animate-shake")}
          >
            {subcategories.map((sub) => {
              const on = selected === sub;
              return (
                <button
                  key={sub}
                  type="button"
                  disabled={submitting}
                  onClick={() => pickOption(sub as LogSubcategory)}
                  aria-pressed={on}
                  data-testid={`log-option-${sub}`}
                  className={cn(CHIP, on && CHIP_ON)}
                >
                  {on && <Check size={18} aria-hidden="true" />}
                  {optionLabel(sub)}
                </button>
              );
            })}
          </div>
        )}
        {noteField}
        {photoRow}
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
      closeLabel={t("close")}
    >
      {body}
    </BottomSheet>
  );
}

// parseVitalValues validates the raw text inputs against the spec's ranges
// (mirroring the server's rules) and returns the numeric payload, or
// undefined when any field is missing, non-numeric, or out of range,
// including the blood-pressure rule that systolic must exceed diastolic.
// Accepts a decimal comma ("37,8").
function parseVitalValues(spec: VitalSpec, raw: Record<string, string>): Record<string, number> | undefined {
  const out: Record<string, number> = {};
  for (const field of spec.fields) {
    const num = parseDecimal(raw[field] ?? "");
    if (!Number.isFinite(num)) return undefined;
    const min = spec.min[field] ?? Number.NEGATIVE_INFINITY;
    const max = spec.max[field] ?? Number.POSITIVE_INFINITY;
    if (num < min || num > max) return undefined;
    out[field] = num;
  }
  if ("systolic" in out && "diastolic" in out && out.systolic <= out.diastolic) {
    return undefined;
  }
  return out;
}
