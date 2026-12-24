"use client";

// Pieces shared by the logging and incident sheets
// (docs/design/logging-sheet.md §1–2, incident-sheet.md §2): the option chip
// style, the "Waktu Sekarang · 14.05 · Ubah" row, the "Kapan?" step
// (docs/superpowers/specs/2026-12-24-time-picker-ranges-design.md) and the
// dictation button inside a note field.

import { useCallback, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Check, Clock, Mic } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  DAY_PARTS,
  manualOption,
  partOf,
  partOption,
  previousRange,
  rangeSlots,
  type BackfillOption,
  type DayPart,
  type TimeRange,
} from "@/lib/backfill";
import { formatClock } from "@/lib/format-time";
import type { useSpeechInput } from "@/lib/use-speech-input";

// Option chip (DESIGN.md §8.3). Selected = accent-soft fill + 2px accent
// border + check icon + 600 weight: three signals, never colour alone.
export const CHIP =
  "touch-target flex w-full items-center justify-center gap-1.5 rounded-md border-[1.5px] border-[var(--color-border-control)] bg-[var(--color-surface)] px-3 text-center text-base font-medium text-[var(--color-text)] transition-colors hover:bg-[var(--color-surface-hover)] disabled:opacity-60";
export const CHIP_ON =
  "border-2 border-[var(--color-accent)] bg-[var(--color-accent-soft)] font-semibold text-[var(--color-accent-ink)] hover:bg-[var(--color-accent-soft)]";

/**
 * When something happened, for a sheet: "Sekarang" (the time of the save)
 * until the person picks a part of the day, a half-hour slot or a typed time
 * today, or the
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

const pad2 = (n: number) => String(n).padStart(2, "0");

/** What "Kapan?" shows when it opens on an existing pick. */
function reopenState(picked: BackfillOption | undefined): {
  expanded: DayPart | null;
  earliest: TimeRange | null;
  manual: string;
} {
  if (!picked) return { expanded: null, earliest: null, manual: "" };
  const d = picked.date;
  const onTile = picked.kind === "block" || (d.getMinutes() % 30 === 0 && d.getSeconds() === 0);
  if (!onTile) return { expanded: null, earliest: null, manual: `${pad2(d.getHours())}:${pad2(d.getMinutes())}` };
  const part = partOf(d);
  if (part) return { expanded: part, earliest: part, manual: "" };
  // 00.00–04.30 tiles are reached through Pagi's "Lebih awal".
  const morning = DAY_PARTS[0];
  return { expanded: morning, earliest: previousRange(morning), manual: "" };
}

/**
 * "Kapan?": Sekarang; Kira-kira (Pagi/Siang/Sore/Malam), where a part is picked
 * at once and opens its half-hour tiles; "Lebih awal" for the range before;
 * and Jam tepat, a native hour:minute field. Never a time after the sheet opened.
 */
export function TimeStep({ when, onDone, testId }: { when: When; onDone: () => void; testId: string }) {
  const t = useTranslations("logging");
  const { openedAt, picked, setPicked, clock } = when;
  // Reopened on a part or a tile: show that part (early tiles under Pagi).
  // A typed or edited time that isn't a tile goes back into the field instead.
  const [initial] = useState(() => reopenState(picked));
  const [expanded, setExpanded] = useState<DayPart | null>(initial.expanded);
  // The earliest range whose tiles are shown; "Lebih awal" moves it back.
  const [earliest, setEarliest] = useState<TimeRange | null>(initial.earliest);
  const [manual, setManual] = useState(initial.manual);
  const [manualError, setManualError] = useState<string | null>(null);

  const partTiles = useMemo(() => (expanded ? rangeSlots(expanded, openedAt) : []), [expanded, openedAt]);
  const tiles = useMemo(
    () =>
      expanded && earliest
        ? rangeSlots({ startHour: earliest.startHour, endHour: expanded.endHour }, openedAt)
        : [],
    [expanded, earliest, openedAt]
  );
  const before = earliest ? previousRange(earliest) : null;
  const beforeTiles = before ? rangeSlots(before, openedAt) : [];

  const pick = (opt: BackfillOption | undefined) => {
    setPicked(opt);
    onDone();
  };
  const openPart = (part: DayPart, opt: BackfillOption) => {
    setManualError(null);
    setPicked(opt);
    setExpanded(part);
    setEarliest(part);
  };
  const useManual = () => {
    const result = manualOption(manual, openedAt);
    if (result.ok) {
      pick(result.option);
      return;
    }
    if (result.reason === "future") {
      const [h, m] = manual.split(":").map(Number);
      const typed = new Date(openedAt);
      typed.setHours(h, m, 0, 0);
      setManualError(t("timeManualFuture", { time: clock(typed), now: clock(openedAt) }));
    }
  };
  const chip = (id: string, label: string, on: boolean, onClick: () => void, disabled = false, narrow = false) => (
    <button
      key={id}
      type="button"
      onClick={onClick}
      aria-pressed={on}
      disabled={disabled}
      data-testid={`${testId}-${id}`}
      className={cn(CHIP, "tabular-nums", narrow && "gap-1 px-1", on && CHIP_ON, disabled && "border-dashed opacity-40")}
    >
      {on && <Check size={narrow ? 16 : 18} aria-hidden="true" className="shrink-0" />}
      {label}
    </button>
  );
  const range = (opts: BackfillOption[]) => ({
    from: clock(opts[0].date),
    to: clock(opts[opts.length - 1].date),
  });
  const partName = (key: string) => t(`backfillBlocks.${key}`);

  return (
    <div className="space-y-4 pb-1" data-testid={testId}>
      {chip("now", t("timeNow", { time: clock(openedAt) }), !picked, () => pick(undefined))}
      <div>
        <p className="mb-2 text-base font-semibold text-[var(--color-text)]">{t("timeApprox")}</p>
        <div className="grid grid-cols-4 gap-2">
          {DAY_PARTS.map((part) => {
            const opt = partOption(part, openedAt);
            return chip(
              `part-${part.key}`,
              partName(part.key),
              expanded?.key === part.key,
              () => opt && openPart(part, opt),
              !opt,
              true
            );
          })}
        </div>
      </div>
      {expanded && partTiles.length > 0 && (
        <div>
          <p className="mb-2 text-base font-semibold text-[var(--color-text)]">
            {t("timePartRange", { part: partName(expanded.key), ...range(partTiles) })}
          </p>
          <div className="grid grid-cols-3 gap-3">
            {tiles.map((opt) =>
              chip(
                opt.key,
                clock(opt.date),
                picked?.date.getTime() === opt.date.getTime(),
                () => pick(opt)
              )
            )}
          </div>
          {before && beforeTiles.length > 0 && (
            <button
              type="button"
              onClick={() => setEarliest(before)}
              data-testid={`${testId}-earlier`}
              className="btn-base btn-secondary touch-target mt-3 w-full text-base"
            >
              {t("timeEarlierRange", range(beforeTiles))}
            </button>
          )}
        </div>
      )}
      <div>
        <label htmlFor={`${testId}-manual`} className="mb-2 block text-base font-semibold text-[var(--color-text)]">
          {t("timeExact")}
        </label>
        <div className="flex gap-3">
          <input
            id={`${testId}-manual`}
            type="time"
            step={60}
            value={manual}
            onChange={(e) => {
              setManual(e.target.value);
              setManualError(null);
            }}
            aria-label={t("timeManualInput")}
            aria-invalid={manualError ? true : undefined}
            aria-describedby={manualError ? `${testId}-manual-error` : undefined}
            data-testid={`${testId}-manual`}
            className={cn(
              "input-base touch-target min-w-0 flex-1 text-lg! tabular-nums",
              // ! because .input-base sits in the utilities layer after Tailwind's own.
              manualError && "border-[var(--color-error)]!"
            )}
          />
          <button
            type="button"
            onClick={useManual}
            disabled={!manual}
            data-testid={`${testId}-manual-use`}
            className="btn-base btn-primary touch-target px-5 text-base"
          >
            {t("timeManualUse")}
          </button>
        </div>
        {manualError && (
          <p
            ref={(el) => el?.scrollIntoView({ block: "nearest" })}
            id={`${testId}-manual-error`}
            role="alert"
            data-testid={`${testId}-manual-error`}
            className="mt-2 scroll-mb-4 rounded-md bg-[var(--color-error-soft)] px-3 py-2 text-base text-[var(--color-error-ink)]"
          >
            {manualError}
          </p>
        )}
      </div>
      {picked?.kind === "block" && (
        <button
          type="button"
          onClick={onDone}
          data-testid={`${testId}-use-part`}
          className="btn-base btn-primary touch-target w-full text-base"
        >
          {t("timeUsePart", { part: partName(picked.key), time: clock(picked.date) })}
        </button>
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
