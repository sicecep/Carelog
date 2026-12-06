import Image from "next/image";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Plus } from "lucide-react";

// Shown edge-to-edge in the card on a 360px phone (illustration 640×640).
const ILLUSTRATION_PX = 160;

/**
 * "Belum ada penerima perawatan" (terawat.md §2), on Terawat and on an empty
 * Hari Ini: the empty-recipients illustration and the one next step.
 * `canAdd` is false for viewers, who only read.
 */
export async function EmptyRecipients({ locale, canAdd }: { locale: string; canAdd: boolean }) {
  const t = await getTranslations({ locale, namespace: "terawat" });
  return (
    <div className="card flex flex-col items-center px-5 py-8 text-center" data-testid="recipients-empty">
      <Image
        src="/assets/illustrations/empty-recipients.webp"
        alt=""
        width={ILLUSTRATION_PX}
        height={ILLUSTRATION_PX}
        className="mb-4 h-40 w-40"
        priority
      />
      <h2 className="text-xl font-semibold text-[var(--color-text)]">{t("emptyTitle")}</h2>
      <p className="mt-2 max-w-sm text-base text-[var(--color-text-muted)]">{t("emptyBody")}</p>
      {canAdd && (
        <Link href={`/${locale}/onboarding`} className="btn-base btn-primary touch-target mt-6 w-full text-base">
          <Plus size={20} aria-hidden="true" />
          <span>{t("emptyCta")}</span>
        </Link>
      )}
    </div>
  );
}
