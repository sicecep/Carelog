"use client";

import { useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { ChevronLeft, HeartHandshake, House } from "lucide-react";
import {
  type LoginRole,
  readLoginRole,
  subscribeLoginRole,
  writeLoginRole,
} from "@/lib/login-role";
import { OwnerLoginForm } from "./owner-login-form";
import { PinLoginForm } from "./pin-login-form";
import { AuthCompact } from "@/components/ui/AuthShell";

interface LoginRoleChoiceProps {
  // Digits-only SUPPORT_WHATSAPP for the owner's "Lupa kata sandi?".
  supportWhatsApp?: string;
  // ?role= from the URL: opens that form directly (deep links, E2E). It
  // wins over the remembered choice for this visit but is not saved.
  initialRole?: LoginRole;
}

/**
 * The login screen asks one question first (login revamp §7; brand v2
 * signin-akun-onboarding.md §1 variant B): caregiver or owner/family? Two
 * pill buttons under the illustration, then the matching form. The answer
 * is remembered so a return visit opens the form straight away, with
 * "Bukan Anda? Ganti" back to the choice.
 *
 * Bu Sari test: a returning caregiver sees the identifier field first, so
 * signing in is the identifier + PIN and nothing more.
 */
export function LoginRoleChoice({ supportWhatsApp, initialRole }: LoginRoleChoiceProps) {
  const t = useTranslations("auth");
  const tSignin = useTranslations("signin");
  const locale = useLocale();
  // Server render has no storage, so it shows the choice (or ?role=); the
  // client then switches to the remembered form. useSyncExternalStore makes
  // that switch without a hydration mismatch.
  const remembered = useSyncExternalStore(subscribeLoginRole, readLoginRole, () => null);
  // "Ganti" on a ?role= link must show the choice even though the prop stays.
  const [ignoreInitial, setIgnoreInitial] = useState(false);
  const role = remembered ?? (ignoreInitial ? null : initialRole) ?? null;

  if (!role) {
    return (
      <div className="flex flex-1 flex-col">
        <h2 className="font-heading text-2xl font-bold text-[var(--color-text)]">{tSignin("headline")}</h2>
        <p className="mt-1 mb-5 text-base text-[var(--color-text-muted)]">{tSignin("chooseHint")}</p>
        <button
          type="button"
          onClick={() => writeLoginRole("caregiver")}
          data-testid="login-role-caregiver"
          className="btn-base btn-primary touch-target w-full gap-2 text-base"
        >
          <HeartHandshake size={22} aria-hidden="true" />
          {tSignin("caregiverButton")}
        </button>
        <button
          type="button"
          onClick={() => writeLoginRole("owner")}
          data-testid="login-role-owner"
          className="btn-base btn-secondary touch-target mt-3 w-full gap-2 text-base"
        >
          <House size={22} aria-hidden="true" />
          {tSignin("ownerButton")}
        </button>
        {/* Only families sign up; caregivers join through an invite. */}
        <p className="mt-auto pt-8 text-center text-base text-[var(--color-text-muted)]">
          {t("noAccount")}{" "}
          <Link
            href={`/${locale}/register`}
            className="font-semibold text-[var(--color-accent)] hover:text-[var(--color-accent-hover)]"
          >
            {t("createAccount")}
          </Link>
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col gap-4">
      {/* The PIN form switches the shell itself (compact, then bare for
          the pad); the owner form keeps the short illustration. */}
      {role === "owner" && <AuthCompact />}
      <button
        type="button"
        // Forget the saved role too: on a shared tablet, "not you" means
        // the next person should not land on this form either.
        onClick={() => {
          setIgnoreInitial(true);
          writeLoginRole(null);
        }}
        data-testid="login-switch-role"
        className="touch-target -ml-1 flex items-center gap-1 self-start rounded-md px-1 text-base font-semibold text-[var(--color-accent)] hover:bg-[var(--color-surface-hover)]"
      >
        <ChevronLeft size={20} aria-hidden="true" />
        {tSignin("switchRole")}
      </button>

      {role === "caregiver" ? (
        <PinLoginForm title={tSignin("caregiverTitle")} />
      ) : (
        <>
          <h2 className="font-heading text-[22px] font-bold text-[var(--color-text)]">{tSignin("ownerTitle")}</h2>
          <OwnerLoginForm supportWhatsApp={supportWhatsApp} />
          <p className="mt-auto pt-4 text-center text-base text-[var(--color-text-muted)]">
            {t("noAccount")}{" "}
            <Link
              href={`/${locale}/register`}
              className="font-semibold text-[var(--color-accent)] hover:text-[var(--color-accent-hover)]"
            >
              {t("createAccount")}
            </Link>
          </p>
        </>
      )}
    </div>
  );
}
