"use client";

// Jadwal obat (step 2 mockup 11, stop confirmation mockup 12). Running plans
// are cards with Ubah and Hentikan for the owner; stopped, ended and paused
// plans are a plain list because their history stays. Caregivers see the
// same list without buttons.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { CircleStop, Loader2, Pencil, Pill, Plus } from "lucide-react";
import {
  formatDay,
  formatPlanTime,
  formatWeekdays,
  isEveryDay,
  medicationApi,
  type MedicationPlan,
} from "@/lib/medication";
import { BottomSheet } from "./BottomSheet";
import { MedicationPlanSheet, type MedicationPlanSheetProps } from "./MedicationPlanSheet";

interface MedicationPlanListProps extends Omit<MedicationPlanSheetProps, "open" | "onClose" | "plan"> {
  plans: MedicationPlan[];
  canEdit: boolean;
}

const RUNNING: MedicationPlan["status"][] = ["active", "scheduled"];

export function MedicationPlanList({ plans, canEdit, ...sheet }: MedicationPlanListProps) {
  const t = useTranslations("health");
  const locale = useLocale();
  const router = useRouter();
  // undefined = closed, null = new plan.
  const [editing, setEditing] = useState<MedicationPlan | null | undefined>(undefined);
  const [stopping, setStopping] = useState<MedicationPlan | null>(null);
  const [busy, setBusy] = useState(false);

  const running = plans.filter((p) => RUNNING.includes(p.status));
  const past = plans.filter((p) => !RUNNING.includes(p.status));
  const icon = (
    <span
      aria-hidden="true"
      className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-[var(--color-accent-soft)] text-[var(--color-accent-ink)]"
    >
      <Pill size={22} />
    </span>
  );

  const stop = async () => {
    if (!stopping) return;
    setBusy(true);
    try {
      await medicationApi.stopPlan(sheet.workspaceId, sheet.recipientId, stopping.id);
      setStopping(null);
      toast.success(t("stopped"));
      router.refresh();
    } catch {
      toast.error(t("stopFailed"));
    } finally {
      setBusy(false);
    }
  };

  const schedule = (p: MedicationPlan) => {
    const times = new Intl.ListFormat(locale === "en" ? "en-GB" : "id-ID", { type: "conjunction" }).format(
      p.times.map((time) => formatPlanTime(time, locale))
    );
    return `${times} · ${isEveryDay(p.weekdays) ? t("medsEveryDay") : formatWeekdays(p.weekdays, locale)}`;
  };
  const period = (p: MedicationPlan) => {
    if (p.status === "scheduled") return t("medsStartsOn", { date: formatDay(p.start_on, locale) });
    if (p.ends_on) return t("medsUntil", { date: formatDay(p.ends_on, locale) });
    return t("medsSince", { date: formatDay(p.start_on, locale) });
  };
  const pastLine = (p: MedicationPlan) => {
    if (p.status === "ended") return t("medsEndedOn", { date: formatDay(p.ends_on, locale) });
    if (p.status === "paused") return t("medsPausedOn", { date: formatDay(p.stopped_on, locale) });
    return t("medsStoppedOn", { date: formatDay(p.stopped_on, locale) });
  };

  return (
    <div className="space-y-4">
      {plans.length === 0 && (
        <div className="card text-center" data-testid="plan-empty">
          <Pill size={36} aria-hidden="true" className="mx-auto mb-2 text-[var(--color-text-muted)]" />
          <p className="text-base font-semibold text-[var(--color-text)]">{t("medsEmpty")}</p>
          <p className="mt-1 text-base text-[var(--color-text-muted)]">{canEdit ? t("medsEmptyHint") : t("medsEmptyCaregiver")}</p>
        </div>
      )}

      {running.length > 0 && (
        <section className="space-y-3" aria-labelledby="plans-running">
          <h2 id="plans-running" className="text-base font-semibold text-[var(--color-text)]">
            {t("medsRunning")}
          </h2>
          {running.map((p) => (
            <article key={p.id} className="card" data-testid="plan-card">
              <div className="flex gap-3">
                {icon}
                <div className="min-w-0 flex-1 wrap-anywhere">
                  <h3 className="text-lg font-semibold text-[var(--color-text)]">{p.name}</h3>
                  <p className="text-base text-[var(--color-text)]">
                    {[p.dose_text, p.meal_instruction ? t(`meal.${p.meal_instruction}`) : ""].filter(Boolean).join(" · ")}
                  </p>
                  <p className="text-base text-[var(--color-text-muted)] tabular-nums">{schedule(p)}</p>
                  <p className="text-base text-[var(--color-text-muted)]">{period(p)}</p>
                  {p.note && <p className="text-base text-[var(--color-text-muted)]">{p.note}</p>}
                </div>
              </div>
              {canEdit && (
                <div className="mt-4 grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setEditing(p)}
                    data-testid="plan-edit"
                    className="btn-base btn-secondary touch-target text-base"
                  >
                    <Pencil size={20} aria-hidden="true" />
                    {t("medsEdit")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setStopping(p)}
                    data-testid="plan-stop"
                    className="btn-base btn-secondary touch-target text-base"
                  >
                    <CircleStop size={20} aria-hidden="true" />
                    {t("medsStop")}
                  </button>
                </div>
              )}
            </article>
          ))}
        </section>
      )}

      {past.length > 0 && (
        <section className="space-y-3" aria-labelledby="plans-past">
          <h2 id="plans-past" className="text-base font-semibold text-[var(--color-text)]">
            {t("medsStoppedHeading")}
          </h2>
          <ul className="card divide-y divide-[var(--color-border)] p-0" data-testid="plan-past-list">
            {past.map((p) => (
              <li key={p.id} className="flex min-h-[72px] items-center gap-3 px-4 py-3" data-testid="plan-past">
                {icon}
                <span className="min-w-0 flex-1 wrap-anywhere">
                  <span className="block text-base font-semibold text-[var(--color-text)]">{p.name}</span>
                  <span className="block text-base text-[var(--color-text-muted)]">{pastLine(p)}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {canEdit && (
        <button type="button" onClick={() => setEditing(null)} data-testid="plan-add" className="btn-base btn-primary touch-target w-full text-base">
          <Plus size={20} aria-hidden="true" />
          {t("medsAdd")}
        </button>
      )}

      <MedicationPlanSheet {...sheet} open={editing !== undefined} plan={editing ?? undefined} onClose={() => setEditing(undefined)} />

      {stopping && (
        <BottomSheet
          open
          onClose={() => !busy && setStopping(null)}
          title={t("stopTitle", { name: stopping.name })}
          closeLabel={t("close")}
          footer={
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                autoFocus
                onClick={() => setStopping(null)}
                data-testid="plan-stop-cancel"
                className="btn-base btn-primary touch-target text-base"
              >
                {t("cancel")}
              </button>
              <button
                type="button"
                onClick={() => void stop()}
                disabled={busy}
                aria-busy={busy}
                data-testid="plan-stop-confirm"
                className="btn-base btn-danger touch-target text-base"
              >
                {busy && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
                {t("medsStop")}
              </button>
            </div>
          }
        >
          <p className="pb-1 text-base text-[var(--color-text-muted)]">{t("stopBody")}</p>
        </BottomSheet>
      )}
    </div>
  );
}
