import { getTranslations } from "next-intl/server";

// Three skeleton rows on the rail and three contributor chips (spec §5).
const SKELETON_ROWS = 3;
const SKELETON_CHIPS = 3;

// Route-segment loading UI for the recipient page, shaped like the Linimasa:
// app bar title, tabs, the instruction banner, date nav, chips and rail rows.
export default async function RecipientLoading() {
  const t = await getTranslations("recipients");

  return (
    <div className="min-h-screen bg-[var(--color-bg)]">
      <div className="flex min-h-16 items-center gap-3 border-b border-[var(--color-border)] bg-[var(--color-surface)] px-4">
        <div className="skeleton h-6 w-6 rounded-md" />
        <div className="skeleton h-6 w-32 rounded-md" />
      </div>
      <main
        className="mx-auto max-w-5xl px-4 py-8 sm:px-6"
        role="status"
        aria-busy="true"
        aria-label={t("loading")}
      >
        <div aria-hidden="true" className="space-y-3">
          <div className="skeleton h-14 w-full rounded-full" />
          <div className="skeleton h-20 w-full rounded-lg" />
          <div className="skeleton h-16 w-full rounded-lg" />
          <div className="flex gap-2">
            {Array.from({ length: SKELETON_CHIPS }, (_, i) => (
              <div key={i} className="skeleton h-12 w-20 rounded-full" />
            ))}
          </div>
          {Array.from({ length: SKELETON_ROWS }, (_, i) => (
            <div key={i} className="flex items-start gap-3 pt-2">
              <div className="skeleton h-5 w-11 rounded-md" />
              <div className="skeleton h-10 w-10 rounded-full" />
              <div className="flex-1 space-y-2">
                <div className="skeleton h-5 w-2/3 rounded-md" />
                <div className="skeleton h-4 w-1/3 rounded-md" />
              </div>
            </div>
          ))}
        </div>
      </main>
    </div>
  );
}
