import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { SupportWhatsAppLink } from "@/components/ui/SupportWhatsAppLink";
import { Clock, X } from "lucide-react";
import { AuthCompact, AuthShell } from "@/components/ui/AuthShell";
import { RejectionReason } from "./rejection-reason";

interface PendingPageProps {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ status?: string }>;
}

// Landing page for accounts blocked by the signup approval gate.
//
// Deliberately requires NO authentication: sign-up and sign-in send users
// here precisely because they were refused a session. Anything gated behind
// auth would be unreachable for the exact audience this page exists for.
//
// Nothing is verified at sign-up and no email or SMS is sent on approval
// (login revamp §4.1), so the page says how to find out instead: try signing
// in later, or message the CareLog admin (SUPPORT_WHATSAPP).
export default async function PendingPage({ params, searchParams }: PendingPageProps) {
  const { locale } = await params;
  const { status } = await searchParams;
  const t = await getTranslations({ locale, namespace: "pending" });
  const common = await getTranslations({ locale, namespace: "common" });

  const rejected = status === "rejected";
  // Digits only, as wa.me expects; anything else hides the button.
  const supportWhatsApp = process.env.SUPPORT_WHATSAPP?.replace(/\D/g, "") || undefined;

  return (
    <AuthShell appName={common("appName")}>
      <AuthCompact />
      <div className="flex flex-1 flex-col items-center gap-3 text-center" data-testid={rejected ? "pending-rejected" : "pending-waiting"}>
        <span
          aria-hidden="true"
          className={`flex h-18 w-18 items-center justify-center rounded-full ${
            rejected
              ? "bg-[var(--color-error-soft)] text-[var(--color-error-ink)]"
              : "bg-[var(--color-lavender-soft)] text-[var(--color-lavender-ink)]"
          }`}
        >
          {rejected ? <X size={34} /> : <Clock size={34} />}
        </span>
        <h1 className="font-heading text-[22px] font-bold text-[var(--color-text)]">
          {rejected ? t("titleRejected") : t("titlePending")}
        </h1>
        <p className="text-base text-[var(--color-text-muted)]">{rejected ? t("bodyRejected") : t("bodyPending")}</p>
        {rejected && <RejectionReason label={t("reasonLabel")} />}
        <p
          className={
            rejected
              ? "text-base text-[var(--color-text-muted)]"
              : "w-full rounded-lg bg-[var(--color-surface-hover)] px-4 py-3 text-left text-base text-[var(--color-text)]"
          }
        >
          {supportWhatsApp
            ? rejected
              ? t("nextRejected")
              : t("nextPending")
            : rejected
              ? t("nextRejectedNoContact")
              : t("nextNoContact")}
        </p>
        <div className="mt-auto w-full space-y-3 pt-2">
          {supportWhatsApp && (
            <SupportWhatsAppLink
              phone={supportWhatsApp}
              message={rejected ? t("whatsAppMessageRejected") : t("whatsAppMessagePending")}
              label={t("whatsAppButton")}
            />
          )}
          <Link href={`/${locale}/login?role=owner`} className="btn-base btn-secondary touch-target w-full text-base">
            {t("backToLogin")}
          </Link>
        </div>
      </div>
    </AuthShell>
  );
}
