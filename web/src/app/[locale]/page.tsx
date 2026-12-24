import Image from "next/image";
import Link from "next/link";
import { Check, Pointer, TriangleAlert, UsersRound, type LucideIcon } from "lucide-react";
import { PLAN_LIMITS } from "@/lib/constants.generated";
import { AppMark } from "@/components/ui/AuthShell";
import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { APIError, authApi } from "@/lib/api-client";

// The illustration's source size (640×640), shown ~250px tall.
const ILLUSTRATION_PX = 640;

interface LandingPageProps {
  params: Promise<{ locale: string }>;
}

// Locale landing: the app's front door. `/` is redirected here by the
// next-intl middleware (localePrefix "always"), so this is the first thing
// an unauthenticated visitor sees: choose login or register.
export default async function LandingPage({ params }: LandingPageProps) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "landing" });
  const common = await getTranslations({ locale, namespace: "common" });

  // A signed-in member opening the app root expects their dashboard, not a
  // login/register choice. Server fetch with the Cookie header forwarded
  // (same pattern as the other authed pages).
  // NOTE: redirect() throws NEXT_REDIRECT, so it must run OUTSIDE this
  // try/catch or the catch swallows it (the dashboard documents the same
  // pitfall) and the member sees the landing anyway.
  const forwarded = { Cookie: (await cookies()).toString() };
  let signedIn = false;
  try {
    const res = await authApi.me(undefined, forwarded);
    signedIn = Boolean(res.data);
  } catch (err) {
    if (!(err instanceof APIError && err.status === 401)) {
      console.error("landing: /auth/me failed", err);
    }
  }
  if (signedIn) redirect(`/${locale}/dashboard`);

  const free = PLAN_LIMITS.free;
  const features: { icon: LucideIcon; soft: string; ink: string; title: string; body: string }[] = [
    { icon: Pointer, soft: "bg-[var(--color-highlight-soft)]", ink: "text-[var(--color-highlight-ink)]", title: t("feature1Title"), body: t("feature1Body") },
    { icon: UsersRound, soft: "bg-[var(--color-contrib-c1-soft)]", ink: "text-[var(--color-contrib-c1-ink)]", title: t("feature2Title"), body: t("feature2Body") },
    { icon: TriangleAlert, soft: "bg-[var(--color-error-soft)]", ink: "text-[var(--color-error-ink)]", title: t("feature3Title"), body: t("feature3Body") },
  ];
  const freeItems = [
    t("freeRecipients", { count: free.maxRecipients }),
    t("freeCaregivers", { count: free.maxCaregivers }),
    t("freeHistory", { count: free.historyDays }),
    t("freeHealth"),
  ];

  // Brand v2 landing (landing-and-account-flows.md §1, variant B): one
  // scrolling page on cream with a 20px gutter.
  return (
    <div className="min-h-dvh bg-[var(--color-bg)]">
      <main className="mx-auto max-w-xl px-5 pt-[calc(1.25rem+env(safe-area-inset-top))] pb-[calc(2rem+env(safe-area-inset-bottom))]">
        <header className="relative flex min-h-14 items-center">
          <div className="[&>div]:static">
            <AppMark appName={common("appName")} />
          </div>
          <Link href={`/${locale}/login`} className="ml-auto flex min-h-14 items-center" data-testid="landing-login">
            <span className="btn-base btn-secondary min-h-11! px-5 text-base">{t("ctaLogin")}</span>
          </Link>
        </header>

        <h1 className="mt-6 font-heading text-[30px] leading-tight font-bold text-[var(--color-text)]">{t("headline")}</h1>
        <p className="mt-2 text-base text-[var(--color-text-muted)]">{t("lead")}</p>
        <Link href={`/${locale}/register`} className="btn-base btn-primary touch-target mt-5 w-full text-base" data-testid="landing-register">
          {t("ctaRegister")}
        </Link>

        <div className="mt-6 flex h-64 items-end justify-center overflow-hidden rounded-[28px] bg-linear-160 from-[var(--color-accent-soft)] via-[var(--color-highlight-soft)] to-[var(--color-lavender-soft)]">
          <Image
            src="/assets/illustrations/onboarding-03-trust.webp"
            alt=""
            width={ILLUSTRATION_PX}
            height={ILLUSTRATION_PX}
            priority
            className="h-[95%] w-auto"
          />
        </div>

        <ul className="mt-6 space-y-3">
          {features.map(({ icon: Icon, soft, ink, title, body }) => (
            <li key={title} className={`flex items-start gap-3 rounded-xl p-4 ${soft}`}>
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[12px] bg-[var(--color-surface)]">
                <Icon size={22} aria-hidden="true" className={ink} />
              </span>
              <span>
                <span className="block text-base font-semibold text-[var(--color-text)]">{title}</span>
                <span className="block text-base text-[var(--color-text-muted)]">{body}</span>
              </span>
            </li>
          ))}
        </ul>

        <section className="mt-4 rounded-xl bg-[var(--color-accent-soft)] p-4" data-testid="landing-free">
          <h2 className="text-base font-semibold text-[var(--color-text)]">{t("freeTitle")}</h2>
          <ul className="mt-2 space-y-1">
            {freeItems.map((item) => (
              <li key={item} className="flex items-center gap-2 text-base text-[var(--color-text)]">
                <Check size={18} aria-hidden="true" className="text-[var(--color-accent)]" />
                {item}
              </li>
            ))}
          </ul>
        </section>
      </main>
    </div>
  );
}
