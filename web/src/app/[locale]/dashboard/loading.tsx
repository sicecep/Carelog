import { getTranslations } from "next-intl/server";

// Six tiles: two rows of the 3-column Catat cepat grid on a phone.
const SKELETON_TILES = 6;

// Route-segment loading UI. The dashboard fetches on the server, so this is
// what shows while that request is in flight instead of a client-side spinner.
// Shaped like the caregiver Hari Ini (spec §3): greeting lines, the recipient
// card, the section heading and the pastel tiles.
export default async function DashboardLoading() {
  const t = await getTranslations("dashboard");

  return (
    <div className="min-h-screen bg-[var(--color-bg)]">
      <main
        className="mx-auto max-w-5xl px-5 pt-6 pb-8 md:px-6 md:pt-8"
        role="status"
        aria-busy="true"
        aria-label={t("loadingRecipients")}
      >
        <div aria-hidden="true">
          <div className="skeleton h-5 w-40 rounded-md" />
          <div className="skeleton mt-2 h-7 w-64 rounded-md" />
          <div className="skeleton mt-2 h-5 w-56 rounded-md" />

          <div className="skeleton mt-6 h-24 w-full rounded-xl" />

          <div className="skeleton mt-6 mb-3 h-6 w-36 rounded-md" />
          <div className="grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-5">
            {Array.from({ length: SKELETON_TILES }, (_, i) => (
              <div key={i} className="skeleton min-h-30 rounded-lg" />
            ))}
          </div>
        </div>
      </main>
    </div>
  );
}
