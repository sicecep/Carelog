import { getTranslations } from "next-intl/server";

// Three card skeletons and a skeleton subtitle (terawat.md §2 "Loading").
const SKELETON_CARDS = 3;

export default async function RecipientsLoading() {
  const t = await getTranslations("terawat");
  return (
    <div className="min-h-screen bg-[var(--color-bg)]">
      <main
        className="mx-auto max-w-5xl px-4 py-6 sm:px-6"
        role="status"
        aria-busy="true"
        aria-label={t("loading")}
      >
        <div aria-hidden="true" className="space-y-3">
          <div className="skeleton h-7 w-32 rounded-md" />
          <div className="skeleton h-5 w-56 rounded-md" />
          {Array.from({ length: SKELETON_CARDS }, (_, i) => (
            <div key={i} className="flex gap-3 rounded-lg bg-[var(--color-surface)] p-3">
              <div className="skeleton h-14 w-14 rounded-md" />
              <div className="flex-1 space-y-2 py-1">
                <div className="skeleton h-5 w-2/3 rounded-md" />
                <div className="skeleton h-4 w-1/2 rounded-md" />
                <div className="skeleton h-4 w-3/4 rounded-md" />
              </div>
            </div>
          ))}
        </div>
      </main>
    </div>
  );
}
