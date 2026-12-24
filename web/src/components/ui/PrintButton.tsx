"use client";

import { Printer } from "lucide-react";

/** Opens the browser's print dialog, where "Save as PDF" lives. Hidden in print. */
export function PrintButton({ label, testId }: { label: string; testId?: string }) {
  return (
    <button type="button" onClick={() => window.print()} data-testid={testId} className="btn-base btn-primary touch-target text-base print:hidden">
      <Printer size={20} aria-hidden="true" />
      {label}
    </button>
  );
}
