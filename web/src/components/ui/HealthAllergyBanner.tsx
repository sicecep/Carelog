import { useTranslations } from "next-intl";
import { CircleAlert, Info, TriangleAlert } from "lucide-react";
import type { AllergyStatus } from "@/lib/constants.generated";
import type { Allergy } from "@/lib/health";

interface HealthAllergyBannerProps {
  status: AllergyStatus;
  allergies: Allergy[];
  /** Card page: one line per allergy, "Penisilin: ruam". */
  detailed?: boolean;
}

/**
 * Allergy banner (docs/design/health-records.md §2): listed = error tone,
 * none = neutral, unknown or no card = warning. No "use client": it renders
 * in the server Kesehatan tab and inside client views alike.
 */
export function HealthAllergyBanner({ status, allergies, detailed = false }: HealthAllergyBannerProps) {
  const t = useTranslations("health");

  if (status === "listed" && allergies.length > 0) {
    const single = allergies.length === 1;
    return (
      <div
        data-testid="allergy-banner"
        data-status="listed"
        className="flex gap-3 rounded-lg bg-[var(--color-error-soft)] px-4 py-3 text-base text-[var(--color-error-ink)]"
      >
        <TriangleAlert size={22} aria-hidden="true" className="mt-0.5 shrink-0" />
        <div className="min-w-0 wrap-anywhere">
          {detailed ? (
            <>
              <p className="font-semibold">{t("allergyHeading")}</p>
              <ul>
                {allergies.map((a, i) => (
                  <li key={i}>{a.reaction ? `${a.name}: ${a.reaction}` : a.name}</li>
                ))}
              </ul>
            </>
          ) : (
            <>
              <p className="font-semibold">{t("allergyListed", { names: allergies.map((a) => a.name).join(", ") })}</p>
              {allergies.some((a) => a.reaction) && (
                <p>
                  {allergies
                    .filter((a) => a.reaction)
                    .map((a) => (single ? a.reaction : `${a.name}: ${a.reaction}`))
                    .join("; ")}
                </p>
              )}
            </>
          )}
        </div>
      </div>
    );
  }
  if (status === "none") {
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
