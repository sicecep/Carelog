"use client";

// Akun as grouped lists (docs/design/signin-akun-onboarding.md §4): 60px rows
// with an icon, label, value and chevron. Each row opens its existing control
// in a sheet (theme, reminders, workspace, plan, delete) or goes to its page
// (password, Administrasi); "Ganti PIN" is a three-step PIN sheet.

import { useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  Bell,
  ChevronRight,
  Clock,
  Globe,
  House,
  KeyRound,
  Loader2,
  LogOut,
  Palette,
  ShieldCheck,
  Sparkles,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { APIError, authApi, type ReminderPrefs, type Workspace } from "@/lib/api-client";
import type { Appearance } from "@/lib/appearance";
import { AppearanceSetting } from "@/components/ui/AppearanceSetting";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { PinPad } from "@/components/ui/PinPad";
import { ReminderSettings } from "@/components/ui/ReminderSettings";
import { WorkspaceSettingsForm } from "@/components/ui/WorkspaceSettingsForm";

export interface PlanUsage {
  planName: string;
  recipients: { used: number; max: number | null };
  caregivers: { used: number; max: number | null };
}

interface AccountListsProps {
  role: "owner" | "caregiver" | "viewer";
  /** Owner workspace settings; null when it failed to load or for non-owners. */
  workspace: Workspace | null;
  plan: PlanUsage | null;
  appearance: Appearance;
  /** Caregiver reminder prefs (caregivers only). */
  reminders: { workspaceId: string; prefs: ReminderPrefs } | null;
  /** Password row: "Ubah" when set, "Atur" otherwise; null hides it. */
  password: "change" | "set" | null;
  /** Caregivers sign in with a PIN, so they get "Ganti PIN". */
  canChangePin: boolean;
  isSuperAdmin: boolean;
}

type Sheet = "theme" | "reminders" | "workspace" | "plan" | "delete" | "pin" | null;

export function AccountLists({
  role,
  workspace,
  plan,
  appearance: initialAppearance,
  reminders,
  password,
  canChangePin,
  isSuperAdmin,
}: AccountListsProps) {
  const t = useTranslations("akun");
  const tWs = useTranslations("workspaceSettings");
  const tReminder = useTranslations("reminderSettings");
  const locale = useLocale();
  const router = useRouter();
  const [sheet, setSheet] = useState<Sheet>(null);
  const [appearance, setAppearance] = useState(initialAppearance);
  const [reminderPrefs, setReminderPrefs] = useState(reminders?.prefs ?? null);
  const [loggingOut, setLoggingOut] = useState(false);
  const close = () => setSheet(null);

  const logout = async () => {
    setLoggingOut(true);
    try {
      // The API clears cl_access/cl_refresh via Set-Cookie; the web app holds no tokens.
      await authApi.logout();
    } catch (err) {
      // Even if revocation fails, leave: staying on a page the person asked
      // to leave is the worse outcome.
      console.error(err);
    }
    router.replace(`/${locale}/login`);
    router.refresh();
  };

  const reminderValue = !reminderPrefs
    ? ""
    : reminderPrefs.disabled
      ? t("reminderOff")
      : reminderPrefs.snoozed_until && reminderPrefs.snoozed_until >= new Date().toISOString().slice(0, 10)
        ? t("reminderSnoozed")
        : t("reminderOn");
  const themeValue = appearance === "system" ? t("themeSystem") : t("themeLight");
  const usageValue =
    plan && plan.caregivers.max !== null
      ? t("planUsage", { plan: plan.planName, used: plan.caregivers.used, max: plan.caregivers.max })
      : plan
        ? t("planUnlimited", { plan: plan.planName })
        : "";

  const accountGroup = (
    <Group title={t("groupAccount")}>
      {password && (
        <Row
          icon={KeyRound}
          label={password === "change" ? t("rowPasswordChange") : t("rowPasswordSet")}
          href={`/${locale}/change-password`}
          testId="akun-password"
        />
      )}
      {canChangePin && <Row icon={KeyRound} label={t("rowPin")} onClick={() => setSheet("pin")} testId="akun-pin" />}
      <Row
        icon={LogOut}
        label={loggingOut ? t("loggingOut") : t("rowLogout")}
        onClick={() => void logout()}
        danger
        busy={loggingOut}
        testId="akun-logout"
      />
    </Group>
  );
  const appearanceGroup = (
    <Group title={t("groupAppearance")}>
      <Row icon={Palette} label={t("rowTheme")} value={themeValue} onClick={() => setSheet("theme")} testId="akun-theme" />
    </Group>
  );

  return (
    <div data-testid="akun-lists">
      {role === "caregiver" && reminders && (
        <Group title={t("groupReminders")}>
          <Row icon={Bell} label={t("rowReminder")} value={reminderValue} onClick={() => setSheet("reminders")} testId="akun-reminders" />
        </Group>
      )}
      {/* Owners lead with their account; caregivers with what they use daily. */}
      {role === "owner" ? (
        <>
          {accountGroup}
          {appearanceGroup}
        </>
      ) : (
        <>
          {appearanceGroup}
          {accountGroup}
        </>
      )}
      {role === "owner" && workspace && (
        <Group title={t("groupWorkspace")}>
          <Row icon={House} label={t("rowName")} value={workspace.name} onClick={() => setSheet("workspace")} testId="akun-ws-name" />
          <Row
            icon={Globe}
            label={t("rowLanguage")}
            value={workspace.locale === "en" ? tWs("localeEN") : tWs("localeID")}
            onClick={() => setSheet("workspace")}
          />
          <Row icon={Clock} label={t("rowTimezone")} value={workspace.timezone} onClick={() => setSheet("workspace")} />
          {plan && <Row icon={Sparkles} label={t("rowPlan")} value={usageValue} onClick={() => setSheet("plan")} testId="akun-plan" />}
          <Row icon={Trash2} label={t("rowDelete")} onClick={() => setSheet("delete")} danger testId="akun-delete" />
        </Group>
      )}
      {isSuperAdmin && (
        <Group title={t("groupAdmin")}>
          <Row icon={ShieldCheck} label={t("rowAdmin")} href={`/${locale}/admin`} testId="akun-admin-link" />
        </Group>
      )}

      {sheet === "theme" && (
        <BottomSheet open onClose={close} title={t("rowTheme")} closeLabel={t("close")}>
          <AppearanceSetting initial={appearance} bare onChange={setAppearance} />
        </BottomSheet>
      )}
      {sheet === "reminders" && reminders && reminderPrefs && (
        <BottomSheet open onClose={close} title={tReminder("title")} subtitle={tReminder("body")} closeLabel={t("close")}>
          <ReminderSettings workspaceId={reminders.workspaceId} initial={reminderPrefs} bare onChange={setReminderPrefs} />
        </BottomSheet>
      )}
      {sheet === "workspace" && workspace && (
        <BottomSheet open onClose={close} title={t("workspaceSheet")} closeLabel={t("close")}>
          <WorkspaceSettingsForm workspace={workspace} locale={locale} section="general" bare onSaved={close} />
        </BottomSheet>
      )}
      {sheet === "delete" && workspace && (
        <BottomSheet open onClose={close} title={t("deleteSheet")} tone="emergency" closeLabel={t("close")}>
          <p className="mb-4 text-base text-[var(--color-text-muted)]">{tWs("deleteWarning")}</p>
          <WorkspaceSettingsForm workspace={workspace} locale={locale} section="danger" bare />
        </BottomSheet>
      )}
      {sheet === "plan" && plan && (
        <BottomSheet open onClose={close} title={t("rowPlan")} subtitle={plan.planName} closeLabel={t("close")}>
          <dl className="space-y-3 pb-1 text-base" data-testid="akun-plan-sheet">
            {[
              { label: t("planRecipients"), usage: plan.recipients },
              { label: t("planCaregivers"), usage: plan.caregivers },
            ].map(({ label, usage }) => (
              <div key={label} className="flex items-center justify-between gap-3 rounded-md bg-[var(--color-surface-hover)] px-4 py-3">
                <dt className="text-[var(--color-text)]">{label}</dt>
                <dd className="font-semibold text-[var(--color-text)]">
                  {usage.max === null ? t("planOfUnlimited", { used: usage.used }) : t("planOf", { used: usage.used, max: usage.max })}
                </dd>
              </div>
            ))}
            <p className="text-[var(--color-text-muted)]">{t("planNote")}</p>
          </dl>
        </BottomSheet>
      )}
      {sheet === "pin" && <ChangePinSheet onClose={close} />}
    </div>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-5">
      <h2 className="mb-2 px-1 text-base font-semibold text-[var(--color-text-muted)]">{title}</h2>
      <ul className="overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-surface)]">{children}</ul>
    </section>
  );
}

function Row({
  icon: Icon,
  label,
  value,
  href,
  onClick,
  danger = false,
  busy = false,
  testId,
}: {
  icon: LucideIcon;
  label: string;
  value?: string;
  href?: string;
  onClick?: () => void;
  danger?: boolean;
  busy?: boolean;
  testId?: string;
}) {
  const body = (
    <>
      <span
        aria-hidden="true"
        className={cn(
          "flex h-9 w-9 shrink-0 items-center justify-center rounded-[12px]",
          danger ? "bg-[var(--color-error-soft)] text-[var(--color-error-ink)]" : "bg-[var(--color-accent-soft)] text-[var(--color-accent-ink)]"
        )}
      >
        {busy ? <Loader2 size={20} className="animate-spin" /> : <Icon size={20} />}
      </span>
      <span className={cn("min-w-0 flex-1 text-base", danger ? "font-semibold text-[var(--color-error-ink)]" : "text-[var(--color-text)]")}>
        {label}
      </span>
      {value && <span className="max-w-[45%] truncate text-base text-[var(--color-text-muted)]">{value}</span>}
      {!danger && <ChevronRight size={20} aria-hidden="true" className="shrink-0 text-[var(--color-text-muted)]" />}
    </>
  );
  const cls =
    "flex min-h-15 w-full items-center gap-3 px-3.5 text-left hover:bg-[var(--color-surface-hover)] disabled:opacity-60";
  return (
    <li className="border-b border-[var(--color-border)] last:border-b-0">
      {href ? (
        <Link href={href} className={cls} data-testid={testId}>
          {body}
        </Link>
      ) : (
        <button type="button" onClick={onClick} disabled={busy} className={cls} data-testid={testId}>
          {body}
        </button>
      )}
    </li>
  );
}

// Ganti PIN: current → new → confirm. The API re-checks the current PIN
// (it counts toward the lockout) and validates the new one.
function ChangePinSheet({ onClose }: { onClose: () => void }) {
  const t = useTranslations("akun");
  const tPin = useTranslations("pin");
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [currentPin, setCurrentPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async (confirm: string) => {
    if (confirm !== newPin) {
      setError(t("pinMismatch"));
      setNewPin("");
      setStep(2);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await authApi.setPIN(currentPin, newPin);
      toast.success(t("pinSaved"));
      onClose();
    } catch (err) {
      // Validation errors read "<field>: <message>".
      const field = err instanceof APIError && err.code === "validation_error" ? err.message.split(":")[0].trim() : "";
      if (field === "current_pin") {
        setError(t("pinWrong"));
        setCurrentPin("");
        setNewPin("");
        setStep(1);
      } else if (field === "pin") {
        // Too easy to guess (sequences, repeats, the phone's last digits).
        setError(tPin("pinTooCommon"));
        setNewPin("");
        setStep(2);
      } else {
        setError(t("pinFailed"));
        setStep(3);
      }
      setBusy(false);
    }
  };

  const titles = { 1: t("pinCurrent"), 2: t("pinNew"), 3: t("pinConfirm") } as const;
  return (
    <BottomSheet open onClose={() => !busy && onClose()} title={t("pinTitle")} subtitle={t("pinStep", { n: step })} closeLabel={t("close")}>
      <div className="space-y-4 pb-1" data-testid="akun-pin-sheet">
        <div className="text-center">
          <p className="font-heading text-lg font-semibold text-[var(--color-text)]">{titles[step]}</p>
          {step === 2 && <p className="text-base text-[var(--color-text-muted)]">{t("pinNewHint")}</p>}
        </div>
        <PinPad
          key={step}
          disabled={busy}
          error={error}
          onComplete={(pin) => {
            setError(null);
            if (step === 1) {
              setCurrentPin(pin);
              setStep(2);
            } else if (step === 2) {
              setNewPin(pin);
              setStep(3);
            } else void save(pin);
          }}
        />
      </div>
    </BottomSheet>
  );
}
