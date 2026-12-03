"use client";

import { useRef } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { cn } from "@/lib/utils";

interface BottomSheetProps {
  /** Whether the sheet is open. Controlled by the parent. */
  open: boolean;
  /** Called for every dismissal: close button, Escape, or a tap on the overlay. */
  onClose: () => void;
  /** Visible heading; also the dialog's accessible name. */
  title: React.ReactNode;
  /** Accessible label for the close (X) button — pass a translated string. */
  closeLabel: string;
  /**
   * Block dismissal by Escape or tapping outside, e.g. while a form has
   * unsaved input (DESIGN.md §8.5: the incident sheet must not be lost to a
   * stray tap). The close button still works; the caller decides what it does.
   */
  preventDismiss?: boolean;
  /** Muted line under the title, e.g. "untuk Budi". */
  subtitle?: React.ReactNode;
  /** Before the title: a back button and/or an icon tile. */
  leading?: React.ReactNode;
  /** Pinned under the scrolling content, above the safe area (§8.5): the primary action. */
  footer?: React.ReactNode;
  /** "emergency": solid emergency-red header with white text (incident DARURAT step). */
  tone?: "default" | "emergency";
  /** Extra classes for the panel (rarely needed). */
  className?: string;
  children: React.ReactNode;
}

/**
 * Shared bottom sheet for caregiver flows (DESIGN.md §8.5), built on Radix
 * Dialog — not Vaul, which is unmaintained. Radix provides what the
 * hand-built sheets lacked: focus trapped inside while open, focus returned
 * to the opener on close, Escape to close, background scroll locked, and the
 * rest of the page hidden from screen readers.
 *
 * Mobile: anchored to the bottom, full width, 28px top corners, at most 92dvh
 * with the content scrolling between a fixed header and an optional pinned
 * footer. From `sm` up: centred dialog. No drag-to-dismiss.
 */
export function BottomSheet({
  open,
  onClose,
  title,
  closeLabel,
  preventDismiss = false,
  subtitle,
  leading,
  footer,
  tone = "default",
  className,
  children,
}: BottomSheetProps) {
  const emergency = tone === "emergency";
  // Radix only restores focus to a <Dialog.Trigger>. Our sheets are opened by
  // the parent's own buttons, so without this focus fell to <body> on close
  // and keyboard / screen-reader users lost their place on the page.
  // onOpenAutoFocus fires before focus moves in, so activeElement is still
  // the element that opened the sheet.
  const returnFocusTo = useRef<HTMLElement | null>(null);

  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next) onClose(); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-[var(--color-overlay)]" />
        <Dialog.Content
          // No separate description: the title plus the sheet's own content
          // is what's announced. Radix requires this to be explicit.
          aria-describedby={undefined}
          onOpenAutoFocus={() => {
            returnFocusTo.current =
              document.activeElement instanceof HTMLElement ? document.activeElement : null;
          }}
          onCloseAutoFocus={(e) => {
            const target = returnFocusTo.current;
            if (target && target.isConnected) {
              e.preventDefault();
              target.focus();
            }
          }}
          onEscapeKeyDown={(e) => { if (preventDismiss) e.preventDefault(); }}
          onInteractOutside={(e) => { if (preventDismiss) e.preventDefault(); }}
          className={cn(
            "fixed inset-x-0 bottom-0 z-50 mx-auto flex w-full max-w-lg flex-col",
            "max-h-[92dvh] rounded-t-2xl bg-[var(--color-surface)] shadow-lg",
            "sm:bottom-auto sm:top-1/2 sm:-translate-y-1/2 sm:rounded-xl",
            className
          )}
        >
          <div
            className={cn(
              "flex shrink-0 items-center gap-3 px-5 pt-4 pb-3 sm:px-6 sm:pt-5",
              emergency && "rounded-t-2xl bg-[var(--color-sev-emergency)] text-white sm:rounded-t-xl"
            )}
          >
            {leading}
            <div className="min-w-0 flex-1">
              <Dialog.Title
                className={cn("text-xl font-semibold wrap-anywhere", emergency ? "text-white" : "text-[var(--color-text)]")}
              >
                {title}
              </Dialog.Title>
              {subtitle && (
                <p className={cn("text-base wrap-anywhere", emergency ? "text-white" : "text-[var(--color-text-muted)]")}>
                  {subtitle}
                </p>
              )}
            </div>
            <Dialog.Close
              aria-label={closeLabel}
              className={cn(
                "btn-base btn-icon touch-target shrink-0",
                emergency ? "bg-transparent text-white hover:bg-[var(--color-sev-emergency-hover)]" : "btn-ghost"
              )}
            >
              <X size={22} aria-hidden="true" />
            </Dialog.Close>
          </div>
          <div
            className={cn(
              "min-h-0 flex-1 overflow-y-auto px-5 pt-2 sm:px-6",
              !footer && "pb-[calc(1.25rem+env(safe-area-inset-bottom))] sm:pb-6"
            )}
          >
            {children}
          </div>
          {footer && (
            <div className="shrink-0 border-t border-[var(--color-border)] px-5 pt-3 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:px-6 sm:pb-5">
              {footer}
            </div>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
