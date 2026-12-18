import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ChevronRight, CircleAlert, HeartPulse, Info, Syringe, TriangleAlert } from "lucide-react";
import type { HealthOverview } from "@/lib/health";
import { RetryButton } from "./retry-button";

interface HealthSectionProps {
  locale: string;
  recipientId: string;
  /** null when the overview failed to load. */
  overview: HealthOverview | null;
}

/**
 * Kesehatan tab (docs/design/health-records.md §2): the allergy banner, then
 * one row per health page. Step 1 has the card and the vaccine history.
 */
export async function HealthSection({ locale, recipientId, overview }: HealthSectionProps) {
  const t = await getTranslations({ locale, namespace: "health" });
  const base = `/${locale}/recipients/${recipientId}/health`;

  return (
    <section aria-labelledby="health-heading" className="mt-4 space-y-4" data-testid="health-section">
      <h2 id="health-heading" className="sr-only">
        {t("tabHeading")}
      </h2>

      {overview ? <AllergyBanner overview={overview} t={t} /> : <HealthLoadError label={t("loadError")} retry={t("retry")} />}

      <ul className="card divide-y divide-[var(--color-border)] p-0">
        <HealthRow
          href={`${base}/card`}
          icon={<HeartPulse size={22} aria-hidden="true" />}
          tone="bg-[var(--color-error-soft)] text-[var(--color-error-ink)]"
          title={t("cardTitle")}
          detail={t("cardRowDetail")}
          testId="health-row-card"
        />
        <HealthRow
          href={`${base}/vaccines`}
          icon={<Syringe size={22} aria-hidden="true" />}
          tone="bg-[var(--color-info-soft)] text-[var(--color-info-ink)]"
          title={t("vaccinesTitle")}
          detail={
            overview
              ? overview.vaccination_count > 0
                ? t("vaccinesCount", { n: overview.vaccination_count })
                : t("vaccinesNone")
              : ""
          }
          testId="health-row-vaccines"
        />
      </ul>
    </section>
  );
}

type T = (key: string, values?: Record<string, string | number>) => string;

/** listed = error tone, none = neutral, unknown or no card = warning (§2). */
function AllergyBanner({ overview, t }: { overview: HealthOverview; t: T }) {
  if (overview.allergy_status === "listed" && overview.allergies.length > 0) {
    const reactions = overview.allergies
      .filter((a) => a.reaction)
      .map((a) => (overview.allergies.length > 1 ? `${a.name}: ${a.reaction}` : a.reaction));
    return (
      <div
        data-testid="allergy-banner"
        data-status="listed"
        className="flex gap-3 rounded-lg bg-[var(--color-error-soft)] px-4 py-3 text-base text-[var(--color-error-ink)]"
      >
        <TriangleAlert size={22} aria-hidden="true" className="mt-0.5 shrink-0" />
        <p className="min-w-0 wrap-anywhere">
          <strong className="block font-semibold">
            {t("allergyListed", { names: overview.allergies.map((a) => a.name).join(", ") })}
          </strong>
          {reactions.length > 0 && reactions.join("; ")}
        </p>
      </div>
    );
  }
  if (overview.allergy_status === "none") {
    return (
      <p
        data-testid="allergy-banner"
        data-status="none"
        className="flex gap-3 rounded-lg bg-[var(--color-surface-hover)] px-4 py-3 text-base text-[var(--color-text)]"
      >
        <Info size={22} aria-hidden="true" className="mt-0.5 shrink-0 text-[var(--color-text-muted)]" />
        {t("allergyNone")}
      </p>
    );
  }
  return (
    <p
      data-testid="allergy-banner"
      data-status="unknown"
      className="flex gap-3 rounded-lg bg-[var(--color-warning-soft)] px-4 py-3 text-base text-[var(--color-warning-ink)]"
    >
      <CircleAlert size={22} aria-hidden="true" className="mt-0.5 shrink-0" />
      {t("allergyUnknown")}
    </p>
  );
}

/**
 * Shown whenever health data could not be loaded. Never falls back to an
 * empty card: "no allergies" would be dangerous (RFC §21.4).
 */
export function HealthLoadError({ label, retry }: { label: string; retry: string }) {
  return (
    <div role="alert" data-testid="health-load-error" className="card space-y-3">
      <p className="flex items-start gap-2 text-base text-[var(--color-error-ink)]">
        <CircleAlert size={22} aria-hidden="true" className="mt-0.5 shrink-0" />
        {label}
      </p>
      <RetryButton label={retry} />
    </div>
  );
}

function HealthRow({
  href,
  icon,
  tone,
  title,
  detail,
  testId,
}: {
  href: string;
  icon: React.ReactNode;
  tone: string;
  title: string;
  detail: string;
  testId: string;
}) {
  return (
    <li>
      <Link
        href={href}
        data-testid={testId}
        className="flex min-h-[72px] items-center gap-3 px-4 py-3 transition-colors hover:bg-[var(--color-surface-hover)]"
      >
        <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-lg ${tone}`}>{icon}</span>
        <span className="min-w-0 flex-1">
          <span className="block text-base font-semibold text-[var(--color-text)]">{title}</span>
          {detail && <span className="block text-base text-[var(--color-text-muted)]">{detail}</span>}
        </span>
        <ChevronRight size={20} aria-hidden="true" className="shrink-0 text-[var(--color-text-muted)]" />
      </Link>
    </li>
  );
}
