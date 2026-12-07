"use client";

import { useState, useCallback, useEffect } from "react";
import { useTranslations, useLocale } from "next-intl";
import { useRouter, useSearchParams } from "next/navigation";
import { CareTypeChip } from "@/components/ui/Chip";
import { AuthShell } from "@/components/ui/AuthShell";
import { ChevronLeft, CircleAlert, Loader2 } from "lucide-react";
import {
  CARE_TYPES,
  DEFAULT_MODULES_FOR_CARE_TYPE,
  CareType,
  Module,
} from "@/lib/constants.generated";
import { APIError, authApi, recipientApi, type AuthWorkspace } from "@/lib/api-client";
import { RecipientDetailsFields } from "@/components/ui/RecipientDetailsFields";
import { ModulePicker } from "@/components/ui/ModulePicker";
import {
  EMPTY_RECIPIENT_DETAILS,
  parseRecipientDetails,
  type RecipientDetailsDraft,
  type RecipientDetailsErrors,
} from "@/lib/recipient-details";

type Step = 1 | 2 | 3;

export default function OnboardingPage() {
  const t = useTranslations("onboarding");
  const tCommon = useTranslations("common");
  const locale = useLocale();
  const router = useRouter();
  // ?new=1 arrives from the Add Recipient button on an existing workspace:
  // skip the welcome intro and start at the form. First-time users (no
  // recipients yet, routed here after login) still get the intro.
  const directAdd = useSearchParams().get("new") === "1";
  const [step, setStep] = useState<Step>(directAdd ? 2 : 1);
  const [name, setName] = useState("");
  const [careType, setCareType] = useState<CareType | null>(null);
  const [enabledModules, setEnabledModules] = useState<Module[]>([]);
  const [details, setDetails] = useState<RecipientDetailsDraft>(EMPTY_RECIPIENT_DETAILS);
  const [detailErrors, setDetailErrors] = useState<RecipientDetailsErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The workspace is provisioned server-side on first login, so it should
  // always resolve. Track the load so the submit button can't fire before the
  // ID is known — the API rejects a create without X-Workspace-ID.
  const [workspace, setWorkspace] = useState<AuthWorkspace | null>(null);
  // "Selamat datang, {first name}": the signed-in owner's own name.
  const [firstName, setFirstName] = useState("");
  const [workspaceLoading, setWorkspaceLoading] = useState(true);

  useEffect(() => {
    authApi
      .me()
      .then((res) => {
        const list = res.data?.workspaces ?? [];
        const active = list.find((w) => w.active) ?? list[0] ?? null;
        setWorkspace(active);
        setFirstName(res.data?.user.full_name?.trim().split(/\s+/)[0] ?? "");
        if (!active) {
          console.warn("onboarding: no workspace found for user");
        }
      })
      .catch((err) => {
        console.error("onboarding: failed to resolve workspace", err);
        if (err instanceof APIError && err.status === 401) {
          router.push(`/${locale}/login`);
        }
      })
      .finally(() => setWorkspaceLoading(false));
  }, [locale, router]);

  const handleCareTypeSelect = useCallback((type: CareType) => {
    setCareType(type);
    // Pre-select the care type's suggested modules; step 3 still offers
    // every module, and the owner may switch any of them on.
    const defaults = DEFAULT_MODULES_FOR_CARE_TYPE[type];
    if (defaults) {
      setEnabledModules([...defaults]);
    }
  }, []);

  const canSubmitStep2 = name.trim().length > 0 && careType !== null;
  const canSubmitStep3 = enabledModules.length > 0;

  // Step 2 -> 3: the optional details must be valid (or empty) to continue.
  const handleStep2Next = () => {
    const { errors } = parseRecipientDetails(details);
    setDetailErrors(errors);
    if (Object.keys(errors).length === 0) setStep(3);
  };

  const handleSubmit = async () => {
    if (!workspace) {
      setError(tCommon("error"));
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      // Call the Go API with workspace header
      const { values } = parseRecipientDetails(details);
      const res = await recipientApi.create(workspace.id, {
        full_name: name,
        care_type: careType!,
        enabled_modules: enabledModules,
        // Empty optional fields are left out rather than sent as blanks.
        ...(values.gender && { gender: values.gender }),
        ...(values.date_of_birth && { date_of_birth: values.date_of_birth }),
        ...(values.weight_kg != null && { weight_kg: values.weight_kg }),
        ...(values.height_cm != null && { height_cm: values.height_cm }),
      });

      if (!res.data) {
        throw new Error("create recipient failed");
      }

      // First-time users land on the dashboard afterwards; an add-in-place
      // flow returns to the list they started from.
      router.push(directAdd ? `/${locale}/recipients` : `/${locale}/dashboard`);
      router.refresh();
    } catch (err) {
      // Show the API's own message when it has one — a bare "something went
      // wrong" hides real causes like a plan limit being hit.
      console.error("onboarding: create recipient failed", err);
      setError(err instanceof APIError ? err.message : tCommon("error"));
    } finally {
      setSubmitting(false);
    }
  };

  // Where "back" from step 2 leads: the welcome intro, or (direct add) the
  // recipients list it came from.
  const exitStep2 = useCallback(() => {
    if (directAdd) router.push(`/${locale}/recipients`);
    else setStep(1);
  }, [directAdd, locale, router]);

  // ── 1. Welcome (signin-akun-onboarding.md §3.1) ──────────────────────
  if (step === 1) {
    const steps = [t("welcomeStep1"), t("welcomeStep2"), t("welcomeStep3")];
    return (
      <AuthShell appName={tCommon("appName")} illustration="onboarding-02-log.webp">
        <div className="flex flex-1 flex-col" data-testid="onboarding-welcome">
          <h1 className="font-heading text-2xl font-bold text-[var(--color-text)]">
            {firstName ? t("welcomeNamed", { name: firstName }) : t("welcome")}
          </h1>
          <p className="mt-1 text-base text-[var(--color-text-muted)]">{t("welcomeBody")}</p>
          <ol className="mt-4 space-y-3">
            {steps.map((label, i) => (
              <li key={label} className="flex items-center gap-3 text-base text-[var(--color-text)]">
                <span
                  aria-hidden="true"
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent)] text-base font-bold text-[var(--color-text-inverse)]"
                >
                  {i + 1}
                </span>
                {label}
              </li>
            ))}
          </ol>
          <button
            type="button"
            onClick={() => setStep(2)}
            data-testid="onboarding-start"
            className="btn-base btn-primary touch-target mt-auto w-full text-base"
          >
            {t("getStarted")}
          </button>
        </div>
      </AuthShell>
    );
  }

  const careTypeName = careType ? t(`careTypeName.${careType}`) : "";

  return (
    <div className="min-h-dvh bg-[var(--color-bg)]">
      <main className="mx-auto flex min-h-dvh max-w-md flex-col px-4 pt-[calc(1rem+env(safe-area-inset-top))] pb-[calc(1.5rem+env(safe-area-inset-bottom))]">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={step === 2 ? exitStep2 : () => setStep(2)}
            aria-label={t("back")}
            className="touch-target -ml-2 flex items-center justify-center rounded-full text-[var(--color-text)] hover:bg-[var(--color-surface-hover)]"
          >
            <ChevronLeft size={24} aria-hidden="true" />
          </button>
          <p className="text-base text-[var(--color-text-muted)]" data-testid="onboarding-step">
            {t("stepOf", { n: step - 1 })}
          </p>
        </div>
        <div
          className="mt-1 mb-4 grid grid-cols-2 gap-1.5"
          role="progressbar"
          aria-valuenow={step - 1}
          aria-valuemin={1}
          aria-valuemax={2}
          aria-label={t("progressLabel")}
        >
          <span className="h-1.5 rounded-full bg-[var(--color-accent)]" />
          <span className={`h-1.5 rounded-full ${step === 3 ? "bg-[var(--color-accent)]" : "bg-[var(--color-border)]"}`} />
        </div>

        {error && (
          <div role="alert" className="mb-4 flex gap-2 rounded-md bg-[var(--color-error-soft)] px-4 py-3 text-base text-[var(--color-error-ink)]">
            <CircleAlert size={20} aria-hidden="true" className="mt-0.5 shrink-0" />
            {error}
          </div>
        )}

        {/* ── 2. Siapa yang Anda rawat? ─────────────────────────────── */}
        {step === 2 && (
          <div className="flex flex-1 flex-col gap-5">
            <h1 className="font-heading text-[22px] font-bold text-[var(--color-text)]">{t("whoTitle")}</h1>
            <div>
              <label htmlFor="onboarding-name" className="mb-1 block text-base font-semibold text-[var(--color-text)]">
                {t("nameLabel")}
              </label>
              <input
                id="onboarding-name"
                type="text"
                autoComplete="off"
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("namePlaceholder")}
                className="input-base w-full text-base!"
              />
            </div>

            <fieldset>
              <legend className="mb-2 text-base font-semibold text-[var(--color-text)]">{t("careTypeLabel")}</legend>
              <div className="grid grid-cols-2 gap-3" role="radiogroup" aria-label={t("careTypeLabel")}>
                {CARE_TYPES.map((id) => (
                  <CareTypeChip key={id} type={id} selected={careType === id} onSelect={handleCareTypeSelect} t={t} />
                ))}
              </div>
              {careType === null && name.trim().length > 0 && (
                <p className="mt-2 text-base text-[var(--color-text-muted)]">{t("careTypeRequired")}</p>
              )}
            </fieldset>

            <RecipientDetailsFields
              idPrefix="onboarding-details"
              value={details}
              onChange={(next) => {
                setDetails(next);
                setDetailErrors({});
              }}
              errors={detailErrors}
            />

            <button
              type="button"
              disabled={!canSubmitStep2}
              onClick={handleStep2Next}
              data-testid="onboarding-next"
              className="btn-base btn-primary touch-target mt-auto w-full text-base"
            >
              {t("next")}
            </button>
          </div>
        )}

        {/* ── 3. Yang dicatat ────────────────────────────────────────── */}
        {step === 3 && (
          <div className="flex flex-1 flex-col gap-4">
            <h1 className="font-heading text-[22px] font-bold wrap-anywhere text-[var(--color-text)]">
              {t("whatTitle", { name: name.trim() })}
            </h1>
            <p className="text-base text-[var(--color-text-muted)]">{t("modulesHint2", { careType: careTypeName })}</p>
            <ModulePicker value={enabledModules} onChange={setEnabledModules} label={t("modulesLabel")} />
            <button
              type="button"
              disabled={!canSubmitStep3 || submitting || workspaceLoading || !workspace}
              aria-busy={submitting}
              onClick={handleSubmit}
              data-testid="onboarding-submit"
              className="btn-base btn-primary touch-target mt-auto w-full text-base"
            >
              {submitting && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
              {t("createProfileSubmit")}
            </button>
          </div>
        )}
      </main>
    </div>
  );
}
