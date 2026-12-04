"use client";

// Day-end summary (CGR-007, docs/design/summary-sheet.md variant B "tick what
// happened"). For care that was given but never logged in real time: tick
// each thing that happened, ＋ for repeats, Simpan. One entry per tick and
// per repeat, flagged is_summary. Between 00.00 and 03.59 (workspace time)
// it summarises yesterday, with a switch to today.

import { useCallback, useEffect, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Check, ChevronDown, Loader2, Plus, TriangleAlert, WifiOff } from "lucide-react";
import { cn } from "@/lib/utils";
import { VITAL_SPECS, type LogCategory, type Module } from "@/lib/constants.generated";
import { LOG_SUBCATEGORIES } from "@/lib/log-subcategories";
import { recipientApi, APIError } from "@/lib/api-client";
import { clockInTimezone } from "@/lib/today";
import { dayInTimezone, shiftDay } from "@/lib/day";
import { useSpeechInput } from "@/lib/use-speech-input";
import { CATEGORY_ORDER, categoryStyle } from "./CategoryIcon";
import { BottomSheet } from "./BottomSheet";
import { CHIP, CHIP_ON, MicButton } from "./sheet-fields";

interface SummarySheetProps {
  /** Whether the sheet is open. Mount it per opening so it starts fresh. */
  open: boolean;
  onClose: () => void;
  recipientId: string;
  /** "Budi · Kamis, 4 Des" under the title. */
  recipientName: string;
  workspaceId: string;
  /** The recipient's enabled modules: one group per module. */
  modules: readonly Module[];
  /** Workspace IANA zone: "today", "after midnight" and dates use it. */
  timezone: string;
  /** Called after a successful save so the parent can refresh. */
  onLogged?: () => void;
}

const NOTE_MAX = 500;
const COUNT_MAX = 99;
// Opened before 04.00 the sheet summarises yesterday (spec §3, S2).
const AFTER_MIDNIGHT_UNTIL_HOUR = 4;
// Categories with no options: one "Terjadi" chip each, under "Kategori lain".
// The note has its own field (decided 2026-12-04) and "other" carries nothing.
const NOT_TICKABLE: readonly string[] = ["note", "other"];

type Key = string; // "meal:snack", or "learning:" for a category with no options
const keyOf = (category: string, subcategory?: string | null) => `${category}:${subcategory ?? ""}`;

export function SummarySheet({
  open,
  onClose,
  recipientId,
  recipientName,
  workspaceId,
  modules,
  timezone,
  onLogged,
}: SummarySheetProps) {
  const t = useTranslations("summarysheet");
  const tCategories = useTranslations("reports.categories");
  const tSubcategories = useTranslations("logging.subcategories");
  const locale = useLocale();

  // Fixed per opening: the sheet is mounted for each one.
  const [now] = useState(() => new Date());
  const today = dayInTimezone(now, timezone);
  const yesterday = shiftDay(today, -1);
  const afterMidnight = Number(clockInTimezone(now, timezone).slice(0, 2)) < AFTER_MIDNIGHT_UNTIL_HOUR;
  const [day, setDay] = useState(afterMidnight ? yesterday : today);
  const isYesterday = day === yesterday;

  const [counts, setCounts] = useState<Record<Key, number>>({});
  const [logged, setLogged] = useState<Set<Key>>(new Set());
  const [note, setNote] = useState("");
  const [showOther, setShowOther] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const speech = useSpeechInput(locale, (text) =>
    setNote((prev) => (prev.trim() ? `${prev.trimEnd()} ${text}` : text).slice(0, NOTE_MAX))
  );

  // What is already logged that day (by anyone) is greyed out.
  useEffect(() => {
    let live = true;
    recipientApi
      .getTimeline(workspaceId, recipientId, day)
      .then((res) => {
        if (!live) return;
        setLogged(new Set((res.data ?? []).flatMap((e) => [keyOf(e.category, e.subcategory), keyOf(e.category)])));
      })
      .catch(() => {
        // Without the day's entries nothing is greyed; ticking still works.
      });
    return () => {
      live = false;
    };
  }, [workspaceId, recipientId, day]);

  const enabled = (modules.length === 0 ? CATEGORY_ORDER : CATEGORY_ORDER.filter((c) => modules.includes(c))).filter(
    (c) => !NOT_TICKABLE.includes(c)
  );
  const optionsOf = (c: LogCategory) => (LOG_SUBCATEGORIES[c] ?? []).filter((s) => !VITAL_SPECS[s]);
  const withOptions = enabled.filter((c) => optionsOf(c).length > 0);
  const others = enabled.filter((c) => optionsOf(c).length === 0);

  const total = useMemo(() => Object.values(counts).reduce((a, b) => a + b, 0), [counts]);
  const freeCount =
    withOptions.reduce((n, c) => n + optionsOf(c).filter((s) => !logged.has(keyOf(c, s))).length, 0) +
    others.filter((c) => !logged.has(keyOf(c))).length;

  const toggle = (key: Key) => {
    setFailed(null);
    setCounts((prev) => {
      const next = { ...prev };
      if (next[key]) delete next[key];
      else next[key] = 1;
      return next;
    });
  };
  const bump = (key: Key) => setCounts((prev) => ({ ...prev, [key]: Math.min(COUNT_MAX, (prev[key] ?? 0) + 1) }));

  const close = useCallback(() => {
    speech.stop();
    onClose();
  }, [speech, onClose]);
  const requestClose = () => {
    if (saving) return;
    if (discarding) return setDiscarding(false);
    if (total > 0 || note.trim()) {
      speech.stop();
      return setDiscarding(true);
    }
    close();
  };

  const save = async () => {
    if (total === 0) return;
    setSaving(true);
    setFailed(null);
    speech.stop();
    const items = Object.entries(counts).map(([key, count]) => {
      const [category, subcategory] = key.split(":");
      return { category: category as LogCategory, subcategory: subcategory || undefined, count };
    });
    try {
      await recipientApi.submitDaySummary(workspaceId, recipientId, {
        items,
        note: note.trim() || undefined,
        day,
      });
      toast.success(t("savedToast", { count: total }));
      onLogged?.();
      close();
    } catch (err) {
      setFailed(err instanceof APIError && err.status < 500 ? err.message : t("failedBody"));
      setSaving(false);
    }
  };

  const dateFmt = new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "id-ID", {
    weekday: "long",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
  const fmtDay = (d: string) => dateFmt.format(new Date(`${d}T00:00:00Z`));

  const chip = (key: Key, label: string) => {
    const n = counts[key] ?? 0;
    const done = logged.has(key);
    const on = n > 0;
    return (
      <span key={key} className="inline-flex max-w-full items-center gap-1.5">
        <button
          type="button"
          onClick={() => toggle(key)}
          disabled={done || saving}
          aria-pressed={on}
          data-testid={`summary-chip-${key}`}
          className={cn(
            CHIP,
            "w-auto px-4",
            on && CHIP_ON,
            done &&
              "border-dashed bg-[var(--color-surface-hover)] text-[var(--color-text-muted)] opacity-100 hover:bg-[var(--color-surface-hover)]"
          )}
        >
          {(on || done) && <Check size={18} aria-hidden="true" />}
          <span className="wrap-anywhere">{n > 1 ? t("times", { label, count: n }) : label}</span>
        </button>
        {on && (
          <button
            type="button"
            onClick={() => bump(key)}
            disabled={saving || n >= COUNT_MAX}
            aria-label={t("addOne", { label, count: n })}
            data-testid={`summary-plus-${key}`}
            className="touch-target flex shrink-0 items-center justify-center rounded-full border-[1.5px] border-[var(--color-accent)] text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)]"
          >
            <Plus size={22} aria-hidden="true" />
          </button>
        )}
      </span>
    );
  };

  const group = (c: LogCategory, chips: React.ReactNode, withIcon: boolean) => {
    const style = categoryStyle(c);
    return (
      <div key={c} role="group" aria-labelledby={`summary-group-${c}`}>
        <p id={`summary-group-${c}`} className="mb-2 flex items-center gap-2.5 font-semibold text-[var(--color-text)]">
          {withIcon && (
            <span aria-hidden="true" className={`flex h-10 w-10 items-center justify-center rounded-full ${style.soft} ${style.ink}`}>
              <style.icon size={20} />
            </span>
          )}
          {tCategories(c)}
        </p>
        <div className="flex flex-wrap gap-2">{chips}</div>
      </div>
    );
  };

  const footer = discarding ? undefined : (
    <div>
      {total === 0 && (
        <p role="status" className="mb-2 text-center text-base text-[var(--color-text-muted)]">
          {t("pickFirst")}
        </p>
      )}
      <button
        type="button"
        onClick={() => void save()}
        disabled={total === 0 || saving}
        aria-busy={saving}
        data-testid="summary-save"
        className="btn-base btn-primary touch-target w-full text-base disabled:opacity-50"
      >
        {saving && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
        {total === 0 ? t("save") : failed ? t("retry", { count: total }) : t("saveCount", { count: total })}
      </button>
    </div>
  );

  return (
    <BottomSheet
      open={open}
      onClose={requestClose}
      title={discarding ? t("discardTitle") : isYesterday ? t("titleYesterday") : t("titleToday")}
      subtitle={discarding ? undefined : t("subtitle", { name: recipientName, date: fmtDay(day) })}
      footer={footer}
      closeLabel={t("close")}
    >
      {discarding ? (
        <div role="alertdialog" aria-labelledby="summary-discard-body" className="space-y-4 pb-1 text-center">
          <span
            aria-hidden="true"
            className="mx-auto flex h-12 w-12 items-center justify-center rounded-md bg-[var(--color-warning-soft)] text-[var(--color-warning-ink)]"
          >
            <TriangleAlert size={24} />
          </span>
          <p id="summary-discard-body" className="text-base text-[var(--color-text-muted)]">
            {t("discardBody", { count: total })}
          </p>
          <div className="grid gap-3">
            <button
              type="button"
              autoFocus
              onClick={() => setDiscarding(false)}
              data-testid="summary-discard-keep"
              className="btn-base btn-primary touch-target w-full text-base"
            >
              {t("discardKeep")}
            </button>
            <button
              type="button"
              onClick={close}
              data-testid="summary-discard-confirm"
              className="btn-base touch-target w-full border-[1.5px]! border-[var(--color-error)]! bg-[var(--color-surface)] text-base text-[var(--color-error-ink)] hover:bg-[var(--color-error-soft)]"
            >
              {t("discardConfirm")}
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-5 pb-1" data-testid="summary-sheet">
          {failed && (
            <div role="alert" className="flex gap-3 rounded-md bg-[var(--color-error-soft)] px-4 py-3 text-base text-[var(--color-error-ink)]">
              <WifiOff size={20} aria-hidden="true" className="mt-0.5 shrink-0" />
              <p>
                <strong className="block font-semibold">{t("failedTitle")}</strong>
                {failed} {t("failedKept")}
              </p>
            </div>
          )}

          <div>
            <p className="text-base text-[var(--color-text-muted)]">
              {freeCount === 0 ? t("allLogged") : isYesterday ? t("hintYesterday") : t("hint")}
            </p>
            {afterMidnight && (
              <button
                type="button"
                onClick={() => {
                  setDay(isYesterday ? today : yesterday);
                  setCounts({});
                }}
                data-testid="summary-switch-day"
                className="touch-target -ml-1 px-1 text-base font-semibold text-[var(--color-accent)]"
              >
                {isYesterday ? t("switchToday", { date: fmtDay(today) }) : t("switchYesterday", { date: fmtDay(yesterday) })}
              </button>
            )}
          </div>

          {withOptions.map((c) =>
            group(
              c,
              optionsOf(c).map((s) => chip(keyOf(c, s), tSubcategories(`${c}.${s}` as Parameters<typeof tSubcategories>[0]))),
              true
            )
          )}

          {others.length > 0 && (
            <div>
              <button
                type="button"
                onClick={() => setShowOther((v) => !v)}
                aria-expanded={showOther}
                aria-controls="summary-other"
                data-testid="summary-other-toggle"
                className="touch-target flex w-full items-center justify-between rounded-md px-1 text-left font-semibold text-[var(--color-text)]"
              >
                {t("otherCategories", { count: others.length })}
                <ChevronDown size={22} aria-hidden="true" className={cn("shrink-0 transition-transform", showOther && "rotate-180")} />
              </button>
              {showOther && (
                <div id="summary-other" className="mt-2 space-y-4">
                  {others.map((c) => group(c, chip(keyOf(c), t("happened")), false))}
                </div>
              )}
            </div>
          )}

          <div>
            <label htmlFor="summary-note" className="mb-2 block font-semibold text-[var(--color-text)]">
              {t("noteLabel")}
            </label>
            <div className="relative">
              <textarea
                id="summary-note"
                rows={2}
                maxLength={NOTE_MAX}
                value={note}
                disabled={saving}
                onChange={(e) => setNote(e.target.value)}
                placeholder={t("notePlaceholder")}
                className={cn("input-base h-auto! w-full resize-none py-3!", speech.supported && "pr-14!")}
              />
              <MicButton speech={speech} testId="summary-mic" />
            </div>
          </div>
        </div>
      )}
    </BottomSheet>
  );
}
