import { Lock } from "lucide-react";

interface HealthLockedProps {
  title: string;
  body: string;
  hint: string;
  testId: string;
}

/**
 * A feature the plan does not include (approved mockups,
 * docs/design/plan-gating-mockups): lock tile, title, what it does, and that
 * saved data is kept. No hooks, so server and client components both use it.
 */
export function HealthLocked({ title, body, hint, testId }: HealthLockedProps) {
  return (
    <section className="card space-y-2" data-testid={testId}>
      <span className="mb-1 inline-flex h-11 w-11 items-center justify-center rounded-[var(--radius-md)] bg-[var(--color-warning-soft)] text-[var(--color-warning-ink)]">
        <Lock size={22} aria-hidden="true" />
      </span>
      <h2 className="font-heading text-lg font-semibold text-[var(--color-text)]">{title}</h2>
      <p className="text-base text-[var(--color-text)]">{body}</p>
      <p className="text-base text-[var(--color-text-muted)]">{hint}</p>
    </section>
  );
}
