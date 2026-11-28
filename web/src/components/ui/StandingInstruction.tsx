"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Pin } from "lucide-react";
import { BottomSheet } from "@/components/ui/BottomSheet";

/**
 * The owner's standing instruction on Hari Ini (DESIGN.md §8.8, Hari Ini
 * spec §0/§1.5): a lavender card clamped to 3 lines. "Baca selengkapnya"
 * appears only when the text is actually cut off, and opens the full text
 * in a sheet.
 */
export function StandingInstruction({ text }: { text: string }) {
  const t = useTranslations("today");
  const tCommon = useTranslations("common");
  const bodyRef = useRef<HTMLParagraphElement>(null);
  const [clamped, setClamped] = useState(false);
  const [open, setOpen] = useState(false);

  // Re-measured on resize: rotating the phone can un-clamp the text.
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setClamped(el.scrollHeight > el.clientHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, [text]);

  return (
    <aside
      aria-labelledby="standing-heading"
      className="rounded-lg bg-[var(--color-lavender-soft)] p-4"
    >
      <h2
        id="standing-heading"
        className="flex items-center gap-2 text-base font-semibold text-[var(--color-lavender-ink)]"
      >
        <Pin size={20} aria-hidden="true" className="shrink-0" />
        {t("standingNote")}
      </h2>
      <p
        ref={bodyRef}
        className="mt-2 line-clamp-3 text-base whitespace-pre-line wrap-anywhere text-[var(--color-text)]"
      >
        {text}
      </p>
      {clamped && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="touch-target -mb-3 inline-flex items-center text-base font-medium text-[var(--color-lavender-ink)] underline"
        >
          {t("instructionMore")}
        </button>
      )}
      <BottomSheet
        open={open}
        onClose={() => setOpen(false)}
        title={t("standingNote")}
        closeLabel={tCommon("close")}
      >
        <p className="text-base whitespace-pre-line wrap-anywhere text-[var(--color-text)]">{text}</p>
      </BottomSheet>
    </aside>
  );
}
