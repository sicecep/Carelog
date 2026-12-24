"use client";

// Ringkasan untuk dokter form (docs/design/health-records.md §6, mockup 28).
// Validation mirrors the API's validateSummaryRequest; the print page shows a
// server 400 with the same messages.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Check, CircleAlert, FileText } from "lucide-react";
import { dayInTimezone, shiftDay } from "@/lib/day";
import {
  MAX_SUMMARY_DAYS,
  SUMMARY_SECTIONS,
  summaryQuery,
  validateSummaryRequest,
  type SummaryError,
  type SummaryErrors,
  type SummarySection,
} from "@/lib/summary";
import { cn } from "@/lib/utils";

type Period = "30" | "90" | "custom";

export interface SummaryFormProps {
  locale: string;
  recipientId: string;
  /** Workspace day, YYYY-MM-DD. */
  today: string;
  /** Workspace timezone: the form may stay open past midnight. */
  timezone: string;
  /** The plan's history window; null on Pro. */
  historyDays: number | null;
}

export function SummaryForm({ locale, recipientId, today, timezone, historyDays }: SummaryFormProps) {
  const t = useTranslations("health");
  const router = useRouter();
  const [period, setPeriod] = useState<Period>("30");
  const currentDay = () => dayInTimezone(new Date(), timezone);
  const [from, setFrom] = useState(shiftDay(today, -29));
  const [to, setTo] = useState(today);
  const [sections, setSections] = useState<Set<SummarySection>>(new Set(SUMMARY_SECTIONS));
  const [insurance, setInsurance] = useState(false);
  const [errors, setErrors] = useState<SummaryErrors>({});

  const pick = (p: Period) => {
    setPeriod(p);
    setErrors((e) => ({ sections: e.sections }));
    if (p === "custom") return;
    const now = currentDay();
    setFrom(shiftDay(now, -(Number(p) - 1)));
    setTo(now);
  };

  const toggle = (s: SummarySection) => {
    const next = new Set(sections);
    if (next.has(s)) next.delete(s);
    else next.add(s);
    setSections(next);
    // Insurance prints inside the card section; without it there is nowhere to put it.
    if (!next.has("card")) setInsurance(false);
    setErrors((e) => ({ ...e, sections: undefined }));
  };

  const open = () => {
    const now = currentDay();
    // The chips count back from the day the button is pressed.
    const range = period === "custom" ? { from, to } : { from: shiftDay(now, -(Number(period) - 1)), to: now };
    const req = { ...range, sections: SUMMARY_SECTIONS.filter((s) => sections.has(s)), insurance };
    const found = validateSummaryRequest(req, now, historyDays);
    setErrors(found);
    if (found.from || found.to) {
      setFrom(range.from);
      setTo(range.to);
      setPeriod("custom");
      return;
    }
    if (found.sections) return;
    router.push(`/${locale}/recipients/${recipientId}/health/summary/print?${summaryQuery(req)}`);
  };

  const message = (e: SummaryError) => t(`summaryError.${e}`, { days: historyDays ?? MAX_SUMMARY_DAYS });

  const dateInput = (name: "from" | "to", label: string, value: string, set: (v: string) => void) => {
    const id = `summary-${name}`;
    const error = errors[name];
    return (
      <div className="min-w-0 flex-1">
        <label htmlFor={id} className="mb-2 block text-base font-semibold text-[var(--color-text)]">
          {label}
        </label>
        <input
          id={id}
          type="date"
          value={value}
          max={today}
          onChange={(e) => {
            set(e.target.value);
            setErrors((prev) => ({ ...prev, [name]: undefined }));
          }}
          aria-invalid={!!error}
          aria-describedby={error ? "summary-period-error" : undefined}
          data-testid={id}
          className={cn("input-base w-full", error && "border-[var(--color-error)] focus:border-[var(--color-error)]")}
        />
      </div>
    );
  };

  const periodError = errors.from ?? errors.to;

  return (
    <form
      className="space-y-5"
      data-testid="summary-form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        open();
      }}
    >
      <fieldset className="space-y-3">
        <legend className="mb-2 text-base font-semibold text-[var(--color-text)]">{t("summaryPeriod")}</legend>
        <div className="flex flex-wrap gap-2">
          {(["30", "90", "custom"] as Period[]).map((p) => (
            <button
              key={p}
              type="button"
              onClick={() => pick(p)}
              aria-pressed={period === p}
              data-testid={`summary-period-${p}`}
              className={cn("chip chip-sm text-base", period === p && "chip-selected font-semibold text-[var(--color-accent-ink)]")}
            >
              {period === p && <Check size={18} aria-hidden="true" />}
              {t(p === "30" ? "summaryPeriod30" : p === "90" ? "summaryPeriod90" : "summaryPeriodCustom")}
            </button>
          ))}
        </div>
        {period === "custom" && (
          <div className="flex gap-3">
            {dateInput("from", t("summaryFrom"), from, setFrom)}
            {dateInput("to", t("summaryTo"), to, setTo)}
          </div>
        )}
        {periodError && (
          <p id="summary-period-error" role="alert" className="flex items-start gap-1.5 text-base text-[var(--color-error-ink)]" data-testid="summary-period-error">
            <CircleAlert size={20} aria-hidden="true" className="mt-0.5 shrink-0" />
            {message(periodError)}
          </p>
        )}
      </fieldset>

      <fieldset>
        <legend className="mb-1 text-base font-semibold text-[var(--color-text)]">{t("summaryIncluded")}</legend>
        {SUMMARY_SECTIONS.map((s) => (
          <label key={s} className="flex min-h-14 cursor-pointer items-center gap-3 text-base text-[var(--color-text)]">
            <input
              type="checkbox"
              checked={sections.has(s)}
              onChange={() => toggle(s)}
              data-testid={`summary-section-${s}`}
              className="h-6 w-6 shrink-0 accent-[var(--color-accent)]"
            />
            {t(`summarySection.${s}`)}
          </label>
        ))}
        <label
          className={cn(
            "flex min-h-14 items-center gap-3 py-1 text-base text-[var(--color-text)]",
            sections.has("card") ? "cursor-pointer" : "cursor-not-allowed"
          )}
        >
          <input
            type="checkbox"
            checked={insurance}
            disabled={!sections.has("card")}
            onChange={(e) => setInsurance(e.target.checked)}
            data-testid="summary-insurance"
            className="h-6 w-6 shrink-0 accent-[var(--color-accent)]"
          />
          <span>
            <span className="block">{t("summaryInsurance")}</span>
            <span className="block text-[var(--color-text-muted)]">
              {t(sections.has("card") ? "summaryInsuranceHint" : "summaryInsuranceNeedsCard")}
            </span>
          </span>
        </label>
        {errors.sections && (
          <p role="alert" className="mt-1 flex items-start gap-1.5 text-base text-[var(--color-error-ink)]" data-testid="summary-sections-error">
            <CircleAlert size={20} aria-hidden="true" className="mt-0.5 shrink-0" />
            {message(errors.sections)}
          </p>
        )}
      </fieldset>

      <p className="text-base text-[var(--color-text-muted)]">{t("summaryNotStored")}</p>

      <button type="submit" data-testid="summary-open" className="btn-base btn-primary touch-target w-full text-base">
        <FileText size={20} aria-hidden="true" />
        {t("summaryOpen")}
      </button>
    </form>
  );
}
