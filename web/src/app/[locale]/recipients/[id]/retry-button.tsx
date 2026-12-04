"use client";

import { useRouter } from "next/navigation";
import { RotateCw } from "lucide-react";

/** "Coba lagi" on a page that failed to load: re-runs the server fetches. */
export function RetryButton({ label }: { label: string }) {
  const router = useRouter();
  return (
    <button type="button" onClick={() => router.refresh()} className="btn-base btn-secondary touch-target w-full text-base">
      <RotateCw size={20} aria-hidden="true" />
      {label}
    </button>
  );
}
