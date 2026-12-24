"use client";

// Tap targets over a HealthChart (mockup 23): each point gets a 56px button;
// the chosen point is ringed and described under the chart. Starts on the
// newest point.

import { useState } from "react";
import { cn } from "@/lib/utils";

interface ChartPointsProps {
  /** Percent of the chart box, one per point. */
  targets: { index: number; left: number; top: number }[];
  /** Every drawn dot, so both blood pressure dots get a ring. */
  rings: { index: number; left: number; top: number; color: string }[];
  details: string[];
  children: React.ReactNode;
}

export function ChartPoints({ targets, rings, details, children }: ChartPointsProps) {
  const [picked, setSelected] = useState(details.length - 1);
  // After a delete and refresh the list can be shorter than the old pick.
  const selected = Math.min(picked, details.length - 1);

  return (
    <div>
      <div className="relative">
        {children}
        {rings
          .filter((r) => r.index === selected)
          .map((r, i) => (
            <span
              key={i}
              aria-hidden="true"
              className="pointer-events-none absolute h-6 w-6 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 bg-transparent"
              style={{ left: `${r.left}%`, top: `${r.top}%`, borderColor: r.color }}
            />
          ))}
        {targets.map((p) => (
          <button
            key={p.index}
            type="button"
            onClick={() => setSelected(p.index)}
            aria-label={details[p.index]}
            aria-pressed={p.index === selected}
            data-testid={`chart-point-${p.index}`}
            className={cn(
              "absolute h-14 w-14 -translate-x-1/2 -translate-y-1/2 rounded-full",
              "focus-visible:outline-3 focus-visible:outline-offset-0 focus-visible:outline-[var(--color-accent)]"
            )}
            style={{ left: `${p.left}%`, top: `${p.top}%` }}
          />
        ))}
      </div>
      {details[selected] && (
        <p
          role="status"
          aria-live="polite"
          data-testid="chart-point-detail"
          className="mt-3 rounded-[var(--radius-md)] bg-[var(--color-accent-soft)] px-3 py-2.5 text-base text-[var(--color-text)]"
        >
          {details[selected]}
        </p>
      )}
    </div>
  );
}
