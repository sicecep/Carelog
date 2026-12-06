import { getTranslations } from "next-intl/server";

// Title and three row skeletons (tim.md §3 "Loading").
const SKELETON_ROWS = 3;

export default async function CareTeamLoading() {
  const t = await getTranslations("tim");
  return (
    <div className="min-h-screen bg-[var(--color-bg)]">
      <main
        className="mx-auto max-w-5xl px-4 py-6 sm:px-6"
        role="status"
        aria-busy="true"
        aria-label={t("loading")}
      >
        <div aria-hidden="true" className="space-y-3">
          <div className="skeleton h-7 w-24 rounded-md" />
          <div className="skeleton h-5 w-56 rounded-md" />
          {Array.from({ length: SKELETON_ROWS }, (_, i) => (
            <div key={i} className="flex items-center gap-3 py-2.5">
              <div className="skeleton h-12 w-12 rounded-full" />
              <div className="flex-1 space-y-2">
                <div className="skeleton h-5 w-2/3 rounded-md" />
                <div className="skeleton h-4 w-1/3 rounded-md" />
                <div className="skeleton h-4 w-3/4 rounded-md" />
              </div>
            </div>
          ))}
        </div>
      </main>
    </div>
  );
}
