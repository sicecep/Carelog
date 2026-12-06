"use client";

// Undang pengasuh (docs/design/invite-and-edit.md §1, variant B): a three-step
// sheet. 1 · Siapa (name, WhatsApp, optional username), 2 · Untuk siapa (the
// recipients assigned on claim; skipped when there are none), 3 · Kirim
// (creates the invite: WhatsApp, Salin tautan, or the failure summary).
//
// Deliberately NOT an email invite: per the PRD, Indonesian ART/nannies are
// reached via WhatsApp. The owner's own WhatsApp sends the pre-filled message.

import { useCallback, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Check, ChevronDown, CircleAlert, Copy, Loader2, UserRoundPlus, UsersRound } from "lucide-react";
import { cn } from "@/lib/utils";
import { APIError, invitationApi } from "@/lib/api-client";
import { joinNames } from "@/lib/today";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { WhatsAppIcon } from "@/components/ui/WhatsAppIcon";

/** A recipient card on step 2. */
export interface InviteRecipientOption {
  id: string;
  name: string;
  /** "Anak · 3 tahun". */
  subtitle: string;
  photoUrl?: string;
}

interface InviteCaregiverProps {
  workspaceId: string;
  /** Active recipients; none skips step 2. */
  recipients: InviteRecipientOption[];
  /** Caregivers left on the plan; null = unlimited. 0 opens "Tim sudah penuh". */
  remaining: number | null;
  /** The plan's caregiver cap (null = unlimited) and its display name. */
  maxCaregivers: number | null;
  planName: string;
  /**
   * The closed-state button: "pill" is the 48px header pill on Tim
   * (tim.md §1), "block" the full-width primary in the empty state.
   */
  trigger?: "default" | "pill" | "block";
  /** Overrides the trigger's label ("Undang", "Undang pengasuh"). */
  triggerLabel?: string;
}

type UsernameStatus = "idle" | "checking" | "available" | "taken" | "invalid";
type Step = 1 | 2 | 3;

// Wait for a pause in typing before asking the API, so a name typed quickly
// costs one request instead of one per key.
const USERNAME_CHECK_DELAY_MS = 400;
const USERNAME_MAX = 30;
const NAME_MAX = 100;

// Mirrors the server rule (domain.NormalizeUsername) closely enough to skip
// a request for names that cannot pass; the server stays the authority.
const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._]{1,28}[a-z0-9]$/;

/**
 * Suggests a username from the caregiver's name: "Mbak Yuni" -> "mbak.yuni".
 * Accents are dropped and anything outside [a-z0-9] becomes a dot.
 */
function suggestUsername(name: string): string {
  const slug = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ".")
    .replace(/^\.+|\.+$/g, "")
    .slice(0, USERNAME_MAX)
    .replace(/\.+$/g, "");
  return USERNAME_PATTERN.test(slug) && /[a-z]/.test(slug) ? slug : "";
}

export function InviteCaregiver({
  workspaceId,
  recipients,
  remaining,
  maxCaregivers,
  planName,
  trigger = "default",
  triggerLabel,
}: InviteCaregiverProps) {
  const t = useTranslations("inviteSheet");
  const [open, setOpen] = useState(false);
  // A fresh sheet per opening: remounting resets every field.
  const [session, setSession] = useState(0);

  const label = triggerLabel ?? t("title");
  const openSheet = () => {
    setSession((n) => n + 1);
    setOpen(true);
  };

  const button =
    trigger === "pill" ? (
      // 48px pill inside a 56px tap area, as on Terawat.
      <button type="button" onClick={openSheet} data-testid="team-invite" className="flex min-h-14 shrink-0 items-center">
        <span className="btn-base btn-primary min-h-12! gap-1.5 px-4 text-base">
          <UserRoundPlus size={20} aria-hidden="true" />
          {label}
        </span>
      </button>
    ) : (
      <button
        type="button"
        onClick={openSheet}
        className={
          trigger === "block"
            ? "btn-base btn-primary touch-target w-full gap-2 text-base"
            : "btn-base btn-secondary touch-target inline-flex items-center gap-2"
        }
      >
        <UserRoundPlus size={20} aria-hidden="true" />
        <span>{label}</span>
      </button>
    );

  return (
    <>
      {button}
      {open && (
        <InviteSheet
          key={session}
          workspaceId={workspaceId}
          recipients={recipients}
          remaining={remaining}
          maxCaregivers={maxCaregivers}
          planName={planName}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function InviteSheet({
  workspaceId,
  recipients,
  remaining,
  maxCaregivers,
  planName,
  onClose,
}: Omit<InviteCaregiverProps, "trigger" | "triggerLabel"> & { onClose: () => void }) {
  const t = useTranslations("inviteSheet");
  const tOld = useTranslations("invitecaregiver");
  const locale = useLocale();
  const router = useRouter();
  const hasRecipients = recipients.length > 0;
  const total = hasRecipients ? 3 : 2;

  const [step, setStep] = useState<Step>(1);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [showUsername, setShowUsername] = useState(false);
  const [username, setUsername] = useState("");
  const [usernameStatus, setUsernameStatus] = useState<UsernameStatus>("idle");
  const checkTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // One recipient: nothing to choose, so it starts picked.
  const [picked, setPicked] = useState<string[]>(recipients.length === 1 ? [recipients[0].id] : []);
  const [stepError, setStepError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const [created, setCreated] = useState<{ whatsappUrl: string; claimUrl: string } | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);

  const trimmedName = name.trim();
  const pickedNames = recipients.filter((r) => picked.includes(r.id)).map((r) => r.name);
  const stepName = (s: Step) => (s === 1 ? t("stepWho") : s === 2 && hasRecipients ? t("stepFor") : t("stepSend"));
  // Step 3 is "step 2 of 2" when there are no recipients to choose.
  const shownStep = !hasRecipients && step === 3 ? 2 : step;

  // Live availability check (spec §5.2), debounced. Called from the change
  // handler rather than an effect so each keystroke schedules exactly one
  // check and a stale answer can be ignored.
  const changeUsername = useCallback(
    (raw: string) => {
      const value = raw.trim().toLowerCase();
      setUsername(raw);
      setStepError(null);
      if (checkTimer.current) clearTimeout(checkTimer.current);
      if (value === "") {
        setUsernameStatus("idle");
        return;
      }
      if (!USERNAME_PATTERN.test(value) || !/[a-z]/.test(value)) {
        setUsernameStatus("invalid");
        return;
      }
      setUsernameStatus("checking");
      checkTimer.current = setTimeout(async () => {
        try {
          const res = await invitationApi.usernameAvailable(workspaceId, value);
          setUsernameStatus(res.data?.available ? "available" : "taken");
        } catch (err) {
          // username_invalid covers the reserved names the pattern lets by.
          setUsernameStatus(err instanceof APIError && err.code === "username_invalid" ? "invalid" : "idle");
        }
      }, USERNAME_CHECK_DELAY_MS);
    },
    [workspaceId]
  );

  const close = () => {
    if (checkTimer.current) clearTimeout(checkTimer.current);
    // A new invite was made: show it under "Undangan tertunda".
    if (created) router.refresh();
    onClose();
  };
  // Typed input that was never sent is not lost to a stray tap.
  const requestClose = () => {
    if (!created && trimmedName !== "" && !submitting) setConfirmDiscard(true);
    else if (!submitting) close();
  };

  const leaveStep1 = () => {
    if (trimmedName === "") {
      setStepError(t("nameRequired"));
      return;
    }
    if (phone.trim() === "" && username.trim() === "") {
      setShowUsername(true);
      setStepError(t("needIdentifier"));
      return;
    }
    if (usernameStatus === "checking" || usernameStatus === "taken" || usernameStatus === "invalid") return;
    setStepError(null);
    if (hasRecipients) setStep(2);
    else void create();
  };

  const leaveStep2 = () => {
    if (picked.length === 0) {
      setStepError(t("forRequired"));
      return;
    }
    setStepError(null);
    void create();
  };

  const create = async () => {
    setSubmitting(true);
    setFailed(null);
    try {
      const res = await invitationApi.create(workspaceId, {
        invitee_name: trimmedName,
        role: "caregiver",
        phone: phone.trim() || undefined,
        username: username.trim().toLowerCase() || undefined,
        recipient_ids: picked,
      });
      setCreated({ whatsappUrl: res.data?.whatsapp_url ?? "", claimUrl: res.data?.claim_url ?? "" });
      setStep(3);
    } catch (err) {
      // A taken or invalid username belongs on step 1, next to the field.
      if (err instanceof APIError && (err.code === "username_taken" || err.code === "username_invalid")) {
        setUsernameStatus(err.code === "username_taken" ? "taken" : "invalid");
        setShowUsername(true);
        setStep(1);
      } else {
        setFailed(err instanceof APIError && err.status < 500 && err.status !== 429 ? err.message : t("failedBody"));
        setStep(3);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const copyLink = async () => {
    if (!created?.claimUrl) return;
    try {
      await navigator.clipboard.writeText(created.claimUrl);
      toast.success(t("copied"));
    } catch {
      setCopyFailed(true);
    }
  };

  const pager = (
    <div className="mt-3 grid gap-1.5" style={{ gridTemplateColumns: `repeat(${total}, minmax(0, 1fr))` }} aria-hidden="true">
      {Array.from({ length: total }, (_, i) => (
        <span
          key={i}
          className={cn("h-1.5 rounded-full", i < shownStep ? "bg-[var(--color-accent)]" : "bg-[var(--color-border)]")}
        />
      ))}
    </div>
  );

  // ── Team full ─────────────────────────────────────────────────────────
  if (remaining !== null && remaining <= 0 && maxCaregivers !== null) {
    return (
      <BottomSheet
        open
        onClose={onClose}
        title={t("title")}
        closeLabel={t("close")}
        footer={
          <Link href={`/${locale}/settings`} className="btn-base btn-primary touch-target w-full text-base">
            {t("seePlans")}
          </Link>
        }
      >
        <div className="flex flex-col items-center pb-2 text-center" data-testid="invite-full">
          <span className="mt-2 flex h-18 w-18 items-center justify-center rounded-full bg-[var(--color-lavender-soft)] text-[var(--color-lavender-ink)]">
            <UsersRound size={32} aria-hidden="true" />
          </span>
          <p className="mt-3 font-heading text-xl font-semibold text-[var(--color-text)]">{t("fullTitle")}</p>
          <p className="mt-1 text-base text-[var(--color-text-muted)]">
            {t("fullBody", { plan: planName, max: maxCaregivers })}
          </p>
        </div>
      </BottomSheet>
    );
  }

  // ── Discard step ──────────────────────────────────────────────────────
  if (confirmDiscard) {
    return (
      <BottomSheet
        open
        onClose={() => setConfirmDiscard(false)}
        title={t("discardTitle")}
        closeLabel={t("close")}
        footer={
          <div className="grid grid-cols-2 gap-3">
            <button
              type="button"
              autoFocus
              onClick={() => setConfirmDiscard(false)}
              data-testid="invite-discard-keep"
              className="btn-base btn-primary touch-target text-base"
            >
              {t("discardKeep")}
            </button>
            <button type="button" onClick={close} data-testid="invite-discard-confirm" className="btn-base btn-danger touch-target text-base">
              {t("discard")}
            </button>
          </div>
        }
      >
        <p className="pb-1 text-base text-[var(--color-text-muted)]">{t("discardBody", { name: trimmedName })}</p>
      </BottomSheet>
    );
  }

  const subtitle = [
    t("stepOf", { n: shownStep, total, step: stepName(step) }),
    step === 1 && remaining !== null && maxCaregivers !== null ? t("remaining", { n: remaining, max: maxCaregivers }) : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const footer =
    step === 1 ? (
      <button
        type="button"
        onClick={leaveStep1}
        disabled={submitting || usernameStatus === "checking"}
        aria-busy={submitting}
        data-testid="invite-next"
        className="btn-base btn-primary touch-target w-full text-base"
      >
        {submitting && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
        {t("next")}
      </button>
    ) : step === 2 ? (
      <div className="grid grid-cols-[1fr_2fr] gap-3">
        <button type="button" onClick={() => setStep(1)} disabled={submitting} className="btn-base btn-secondary touch-target text-base">
          {t("back")}
        </button>
        <button
          type="button"
          onClick={leaveStep2}
          disabled={submitting}
          aria-busy={submitting}
          data-testid="invite-next"
          className="btn-base btn-primary touch-target text-base"
        >
          {submitting && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
          {t("next")}
        </button>
      </div>
    ) : failed ? (
      <div className="grid grid-cols-[1fr_2fr] gap-3">
        <button
          type="button"
          onClick={() => {
            setFailed(null);
            setStep(hasRecipients ? 2 : 1);
          }}
          disabled={submitting}
          className="btn-base btn-secondary touch-target text-base"
        >
          {t("back")}
        </button>
        <button
          type="button"
          onClick={() => void create()}
          disabled={submitting}
          aria-busy={submitting}
          data-testid="invite-retry"
          className="btn-base btn-primary touch-target text-base"
        >
          {submitting && <Loader2 size={20} aria-hidden="true" className="animate-spin" />}
          {t("retry")}
        </button>
      </div>
    ) : (
      <button type="button" onClick={close} data-testid="invite-done" className="btn-base btn-primary touch-target w-full text-base">
        {t("done")}
      </button>
    );

  return (
    <BottomSheet
      open
      onClose={requestClose}
      title={t("title")}
      subtitle={
        <>
          <span data-testid="invite-step">{subtitle}</span>
          {pager}
        </>
      }
      closeLabel={t("close")}
      footer={footer}
    >
      <div className="pb-1" data-testid="invite-sheet">
        {step === 1 && (
          <div className="space-y-4">
            <p className="font-heading text-lg font-semibold text-[var(--color-text)]">{t("whoHeading")}</p>
            <div>
              <label htmlFor="invite-name" className="mb-1 block text-base font-semibold text-[var(--color-text)]">
                {t("nameLabel")}
              </label>
              <input
                id="invite-name"
                type="text"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setStepError(null);
                }}
                placeholder={t("namePlaceholder")}
                maxLength={NAME_MAX}
                autoComplete="off"
                className="input-base w-full text-base!"
              />
            </div>
            <div>
              <label htmlFor="invite-phone" className="mb-1 block text-base font-semibold text-[var(--color-text)]">
                {t("phoneLabel")}
              </label>
              <input
                id="invite-phone"
                type="tel"
                inputMode="tel"
                autoComplete="off"
                value={phone}
                onChange={(e) => {
                  setPhone(e.target.value);
                  setStepError(null);
                }}
                placeholder="0812…"
                aria-describedby="invite-phone-hint"
                className="input-base w-full text-base!"
              />
              <p id="invite-phone-hint" className="mt-1 text-base text-[var(--color-text-muted)]">
                {t("phoneHint")}
              </p>
            </div>

            {!showUsername ? (
              <button
                type="button"
                onClick={() => setShowUsername(true)}
                aria-expanded={false}
                aria-controls="invite-username-group"
                data-testid="invite-username-toggle"
                className="flex min-h-14 w-full items-center justify-between gap-2 border-t border-[var(--color-border)] text-left text-base text-[var(--color-text)]"
              >
                <span>
                  {t("usernameToggle")} <strong className="text-[var(--color-accent)]">{t("usernameToggleAction")}</strong>
                </span>
                <ChevronDown size={22} aria-hidden="true" className="shrink-0 text-[var(--color-text-muted)]" />
              </button>
            ) : (
              <UsernameField
                username={username}
                status={usernameStatus}
                suggestion={username.trim() === "" ? suggestUsername(name) : ""}
                onChange={changeUsername}
                labels={{
                  label: tOld("usernameLabel"),
                  hint: tOld("usernameHint"),
                  checking: tOld("usernameChecking"),
                  available: tOld("usernameAvailable"),
                  taken: tOld("usernameTaken"),
                  invalid: tOld("usernameInvalid"),
                  suggest: (u) => tOld("usernameSuggest", { username: u }),
                }}
              />
            )}
          </div>
        )}

        {step === 2 && (
          <fieldset className="space-y-3">
            <legend className="mb-3 font-heading text-lg font-semibold text-[var(--color-text)]">
              {t("forHeading", { name: trimmedName })}
            </legend>
            {recipients.map((r) => {
              const on = picked.includes(r.id);
              return (
                <button
                  key={r.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => {
                    setStepError(null);
                    setPicked((prev) => (on ? prev.filter((id) => id !== r.id) : [...prev, r.id]));
                  }}
                  data-testid={`invite-recipient-${r.id}`}
                  className={cn(
                    "flex min-h-18 w-full items-center gap-3 rounded-lg px-3.5 text-left transition-colors",
                    on
                      ? "border-2 border-[var(--color-accent)] bg-[var(--color-accent-soft)]"
                      : "border-[1.5px] border-[var(--color-border-control)] bg-[var(--color-surface)] hover:bg-[var(--color-surface-hover)]"
                  )}
                >
                  <RecipientThumb option={r} />
                  <span className="min-w-0 flex-1">
                    <span className="block text-base font-semibold wrap-anywhere text-[var(--color-text)]">{r.name}</span>
                    {r.subtitle && <span className="block text-base text-[var(--color-text-muted)]">{r.subtitle}</span>}
                  </span>
                  {on ? (
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent)] text-[var(--color-text-inverse)]">
                      <Check size={16} aria-hidden="true" />
                    </span>
                  ) : (
                    <span className="h-7 w-7 shrink-0 rounded-full border-[1.5px] border-[var(--color-border-control)]" />
                  )}
                </button>
              );
            })}
            <p className="text-base text-[var(--color-text-muted)]">{t("forHint")}</p>
          </fieldset>
        )}

        {step === 3 && failed && (
          <div className="space-y-4" data-testid="invite-failed">
            <div role="alert" className="flex gap-2 rounded-md bg-[var(--color-error-soft)] px-4 py-3 text-base text-[var(--color-error-ink)]">
              <CircleAlert size={22} aria-hidden="true" className="mt-0.5 shrink-0" />
              <span>
                <strong className="block font-semibold">{t("failedTitle")}</strong>
                {failed}
              </span>
            </div>
            <dl className="space-y-2 text-base">
              <SummaryRow label={t("summaryName")} value={trimmedName} />
              {phone.trim() && <SummaryRow label={t("summaryPhone")} value={phone.trim()} />}
              {username.trim() && <SummaryRow label={t("summaryUsername")} value={username.trim().toLowerCase()} />}
              {pickedNames.length > 0 && <SummaryRow label={t("summaryFor")} value={pickedNames.join(", ")} />}
            </dl>
          </div>
        )}

        {step === 3 && created && (
          <div className="flex flex-col items-center text-center" data-testid="invite-ready">
            <span className="mt-1 flex h-18 w-18 items-center justify-center rounded-full bg-[var(--color-accent-soft)] text-[var(--color-accent)]">
              <Check size={36} aria-hidden="true" />
            </span>
            <p role="status" className="mt-3 font-heading text-xl font-semibold text-[var(--color-text)]">
              {t("readyTitle", { name: trimmedName })}
            </p>
            <p className="text-base text-[var(--color-text-muted)]">{t("readyBody")}</p>
            {created.whatsappUrl && (
              <a
                href={created.whatsappUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="invite-whatsapp"
                className="btn-base touch-target mt-4 w-full gap-2 bg-[var(--color-whatsapp)] text-base text-[var(--color-whatsapp-ink)] hover:bg-[var(--color-whatsapp-hover)]"
              >
                <WhatsAppIcon size={22} aria-hidden="true" />
                {t("sendWhatsApp")}
              </a>
            )}
            {created.claimUrl && (
              <button
                type="button"
                onClick={() => void copyLink()}
                data-testid="invite-copy"
                className="btn-base btn-secondary touch-target mt-3 w-full gap-2 text-base"
              >
                <Copy size={20} aria-hidden="true" />
                {t("copyLink")}
              </button>
            )}
            {copyFailed && (
              <div className="mt-2 w-full text-left">
                <p className="text-base text-[var(--color-text-muted)]">{t("copyFailed")}</p>
                <p className="mt-1 select-all break-all rounded-md bg-[var(--color-surface-hover)] px-3 py-2 font-mono text-base text-[var(--color-text)]">
                  {created.claimUrl}
                </p>
              </div>
            )}
            <p className="mt-4 w-full rounded-md bg-[var(--color-surface-hover)] px-3 py-3 text-left text-base text-[var(--color-text)]" data-testid="invite-info">
              {pickedNames.length > 0
                ? t("readyInfo", { name: trimmedName, recipients: joinNames(pickedNames, t("and")) })
                : t("readyInfoNone", { name: trimmedName })}
            </p>
          </div>
        )}

        {stepError && (
          <p role="alert" className="mt-3 flex items-start gap-1.5 text-base text-[var(--color-error-ink)]">
            <CircleAlert size={20} aria-hidden="true" className="mt-0.5 shrink-0" />
            {stepError}
          </p>
        )}
      </div>
    </BottomSheet>
  );
}

function SummaryRow({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-[var(--color-text-muted)]">{label}</dt>
      <dd className="font-semibold wrap-anywhere text-[var(--color-text)]">{value}</dd>
    </div>
  );
}

function RecipientThumb({ option }: { option: InviteRecipientOption }) {
  if (option.photoUrl) {
    // Owner-uploaded photo on the media host; not optimised by next/image.
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={option.photoUrl} alt="" className="h-12 w-12 shrink-0 rounded-md object-cover" />;
  }
  return (
    <span
      aria-hidden="true"
      className="flex h-12 w-12 shrink-0 items-center justify-center rounded-md bg-linear-to-br from-[var(--color-highlight-soft)] to-[var(--color-highlight)] font-heading text-lg font-bold text-[var(--color-highlight-ink)]"
    >
      {option.name.trim().charAt(0).toUpperCase()}
    </span>
  );
}

function UsernameField({
  username,
  status,
  suggestion,
  onChange,
  labels,
}: {
  username: string;
  status: UsernameStatus;
  suggestion: string;
  onChange: (raw: string) => void;
  labels: {
    label: string;
    hint: string;
    checking: string;
    available: string;
    taken: string;
    invalid: string;
    suggest: (username: string) => string;
  };
}) {
  return (
    <div id="invite-username-group" className="border-t border-[var(--color-border)] pt-4">
      <label htmlFor="invite-username" className="mb-1 block text-base font-semibold text-[var(--color-text)]">
        {labels.label}
      </label>
      <input
        id="invite-username"
        type="text"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        value={username}
        onChange={(e) => onChange(e.target.value)}
        maxLength={USERNAME_MAX}
        aria-describedby="invite-username-hint invite-username-status"
        data-testid="invite-username"
        className="input-base w-full text-base!"
      />
      {suggestion && (
        <button
          type="button"
          onClick={() => onChange(suggestion)}
          className="touch-target mt-1 rounded-md px-2 text-base font-semibold text-[var(--color-accent)] hover:bg-[var(--color-surface-hover)]"
        >
          {labels.suggest(suggestion)}
        </button>
      )}
      <p id="invite-username-status" aria-live="polite" className="mt-1 text-base">
        {status === "checking" && <span className="text-[var(--color-text-muted)]">{labels.checking}</span>}
        {status === "available" && <span className="text-[var(--color-success-ink)]">{labels.available}</span>}
        {status === "taken" && <span className="text-[var(--color-error-ink)]">{labels.taken}</span>}
        {status === "invalid" && <span className="text-[var(--color-error-ink)]">{labels.invalid}</span>}
      </p>
      <p id="invite-username-hint" className="mt-1 text-base text-[var(--color-text-muted)]">
        {labels.hint}
      </p>
    </div>
  );
}
