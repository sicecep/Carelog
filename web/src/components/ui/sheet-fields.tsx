"use client";

// Pieces shared by the logging and incident sheets
// (docs/design/logging-sheet.md §1–2, incident-sheet.md §2): the option chip
// style, the "Waktu Sekarang · 14.05 · Ubah" row, the "Kapan?" step and the
// dictation button inside a note field.

import { useCallback, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Check, Clock, Mic } from "lucide-react";
import { cn } from "@/lib/utils";
import { buildBackfillOptions, type BackfillOption } from "@/lib/backfill";
import { formatClock } from "@/lib/format-time";
import type { useSpeechInput } from "@/lib/use-speech-input";

// Option chip (DESIGN.md §8.3). Selected = accent-soft fill + 2px accent
// border + check icon + 600 weight: three signals, never colour alone.
export const CHIP =
  "touch-target flex w-full items-center justify-center gap-1.5 rounded-md border-[1.5px] border-[var(--color-border-control)] bg-[var(--color-surface)] px-3 text-center text-base font-medium text-[var(--color-text)] transition-colors hover:bg-[var(--color-surface-hover)] disabled:opacity-60";
export const CHIP_ON =
  "border-2 border-[var(--color-accent)] bg-[var(--color-accent-soft)] font-semibold text-[var(--color-accent-ink)] hover:bg-[var(--color-accent-soft)]";

// "Jam tepat" shows the last three hours; "Lebih awal" shows the rest of today.
const SLOTS_SHOWN = 6;
const SLOTS_ALL = 48;

/**
 * When something happened, for a sheet: "Sekarang" (the time of the save)
 * until the person picks a part of the day or a half-hour slot today, or the
 * entry's own time when editing. Times
 * are built from and shown in the phone's clock, as backfill always was.
 */
export function useWhen(initialAt?: Date) {
  const t = useTranslations("logging");
  const locale = useLocale();
  // Taken once per opening: the sheets are remounted for each one.
  const [openedAt] = useState(() => new Date());
  const [timezone] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  // undefined = "Sekarang". An edited entry starts on its own time.
  const [picked, setPicked] = useState<BackfillOption | undefined>(() =>
    initialAt ? { key: "logged", date: initialAt, kind: "slot" } : undefined
  );

  const clock = useCallback((d: Date) => formatClock(d.toISOString(), locale, timezone), [locale, timezone]);
  const label = picked
    ? picked.kind === "block"
      ? t("timeBlock", { block: t(`backfillBlocks.${picked.key}`), time: clock(picked.date) })
      : clock(picked.date)
    : t("timeNow", { time: clock(openedAt) });

  return {
    openedAt,
    picked,
    setPicked,
    clock,
    /** "Sekarang · 14.05", "Pagi · 08.00" or "13.30". */
    label,
    /** The instant to save: the picked time, or now. */
    resolve: () => picked?.date ?? new Date(),
  };
}

export type When = ReturnType<typeof useWhen>;

/** "Waktu Sekarang · 14.05 … Ubah": a 56px row that opens the "Kapan?" step. */
export function TimeRow({
  when,
  label,
  onOpen,
  disabled,
  testId,
}: {
  when: When;
  /** "Waktu" or "Waktu kejadian". */
  label: string;
  onOpen: () => void;
  disabled?: boolean;
  testId: string;
}) {
  const t = useTranslations("logging");
  return (
    <button
      type="button"
      onClick={onOpen}
      disabled={disabled}
      data-testid={testId}
      className="touch-target flex w-full items-center gap-3 rounded-md bg-[var(--color-bg)] px-4 text-left text-base text-[var(--color-text)]"
    >
      <Clock size={20} aria-hidden="true" className="shrink-0 text-[var(--color-text-muted)]" />
      <span className="min-w-0 flex-1">
        {label} <strong className="font-semibold tabular-nums">{when.label}</strong>
      </span>
      <span className="font-semibold text-[var(--color-accent)]">{t("timeChange")}</span>
    </button>
  );
}

/** "Kapan?": Sekarang, Kira-kira (Pagi/Siang/Sore), Jam tepat. One tap picks. */
export function TimeStep({ when, onDone, testId }: { when: When; onDone: () => void; testId: string }) {
  const t = useTranslations("logging");
  const [more, setMore] = useState(false);
  const { openedAt, picked, setPicked, clock } = when;
  const options = useMemo(() => buildBackfillOptions(openedAt, more ? SLOTS_ALL : SLOTS_SHOWN), [openedAt, more]);

  const pick = (opt: BackfillOption | undefined) => {
    setPicked(opt);
    onDone();
  };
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

  return (
    <div className="space-y-4 pb-1" data-testid={testId}>
      {chip("now", t("timeNow", { time: clock(openedAt) }), !picked, () => pick(undefined))}
      {options.blocks.length > 0 && (
        <div>
          <p className="mb-2 text-base font-semibold text-[var(--color-text)]">{t("timeApprox")}</p>
          <div className="grid grid-cols-3 gap-3">
            {options.blocks.map((opt) =>
              chip(opt.key, t(`backfillBlocks.${opt.key}`), picked?.key === opt.key, () => pick(opt))
            )}
          </div>
        </div>
      )}
      {options.slots.length > 0 && (
        <div>
          <p className="mb-2 text-base font-semibold text-[var(--color-text)]">{t("timeExact")}</p>
          <div className="grid grid-cols-3 gap-3">
            {options.slots.map((opt) => chip(opt.key, clock(opt.date), picked?.key === opt.key, () => pick(opt)))}
          </div>
          {!more && options.slots.length === SLOTS_SHOWN && (
            <button
              type="button"
              onClick={() => setMore(true)}
              className="btn-base btn-secondary touch-target mt-3 w-full text-base"
            >
              {t("timeEarlier")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** The 56px mic in the bottom-right corner of a note field; nothing where unsupported. */
export function MicButton({ speech, testId }: { speech: ReturnType<typeof useSpeechInput>; testId: string }) {
  const t = useTranslations("logging");
  if (!speech.supported) return null;
  return (
    <button
      type="button"
      onClick={speech.listening ? speech.stop : speech.start}
      aria-pressed={speech.listening}
      aria-label={t(speech.listening ? "micStop" : "micStart")}
      data-testid={testId}
      className={cn(
        "touch-target absolute right-0 bottom-0 flex items-center justify-center rounded-full",
        speech.listening ? "text-[var(--color-error-ink)]" : "text-[var(--color-accent)]"
      )}
    >
      <Mic size={22} aria-hidden="true" className={speech.listening ? "animate-pulse" : undefined} />
    </button>
  );
}
