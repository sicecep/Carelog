import type { ReactNode } from "react";
import Image from "next/image";

interface AuthShellProps {
  appName: string;
  /** Illustration under /assets/illustrations (default: onboarding-01-connect). */
  illustration?: string;
  /** Kept for callers; brand v2 puts the headline in the sheet instead. */
  tagline?: string;
  children: ReactNode;
}

// The illustration at its tallest (the choice screen); 640×640 source.
const ILLUSTRATION_PX = 300;

/**
 * Layout for every screen before the app (login, register, pending, invite,
 * change password), brand v2 (docs/design/signin-akun-onboarding.md §1): an
 * illustration on a soft sage → peach → lavender field with the CareLog mark
 * top-left, and a cream sheet with 32px top corners holding the content.
 *
 * Three heights, chosen by a marker the page renders inside the sheet:
 *   - default: the illustration fills the top ~45% (the choice screens)
 *   - `<AuthCompact />`: a short field with a small illustration (forms)
 *   - `<AuthBare />`: the mark row only, so the PIN pad fits a 360×780 screen
 *
 * On phones it is full screen and the sheet fills the rest, so a form can pin
 * its main button to the bottom with `mt-auto` (thumb zone). From md it is one
 * centred card. No hooks, so server and client pages can both use it.
 */
export function AuthShell({ appName, illustration = "onboarding-01-connect.webp", children }: AuthShellProps) {
  return (
    <div className="group flex min-h-dvh flex-col bg-[var(--color-bg)] text-[var(--color-text)] md:items-center md:justify-center md:bg-[var(--color-surface-hover)] md:px-4 md:py-10">
      <div className="flex w-full flex-1 flex-col md:max-w-md md:flex-none md:overflow-hidden md:rounded-[32px] md:shadow-[var(--shadow-xl)]">
        <header
          className="relative flex h-[clamp(260px,45dvh,360px)] items-end justify-center overflow-hidden bg-linear-160 from-[var(--color-accent-soft)] via-[var(--color-highlight-soft)] to-[var(--color-lavender-soft)] pt-[env(safe-area-inset-top)] group-has-[[data-auth-compact]]:h-48 group-has-[[data-auth-bare]]:h-auto group-has-[[data-auth-bare]]:bg-none group-has-[[data-auth-bare]]:pb-2"
        >
          <AppMark appName={appName} />
          <Image
            src={`/assets/illustrations/${illustration}`}
            alt=""
            width={ILLUSTRATION_PX}
            height={ILLUSTRATION_PX}
            priority
            className="mb-6 h-auto max-h-[85%] w-auto group-has-[[data-auth-compact]]:max-h-[70%] group-has-[[data-auth-bare]]:hidden"
          />
        </header>
        <main className="relative -mt-8 flex flex-1 flex-col rounded-t-[32px] bg-[var(--color-bg)] px-5 pb-[calc(1.5rem+env(safe-area-inset-bottom))] pt-6 group-has-[[data-auth-bare]]:mt-0 group-has-[[data-auth-bare]]:rounded-none group-has-[[data-auth-bare]]:pt-2">
          {children}
        </main>
      </div>
    </div>
  );
}

/**
 * The CareLog mark: a leaf-heart in sage and forest with a terracotta dot,
 * on a white rounded square, and the name. Inline SVG, no request.
 */
export function AppMark({ appName }: { appName: string }) {
  return (
    <div className="absolute top-[calc(1.25rem+env(safe-area-inset-top))] left-4 flex items-center gap-2 group-has-[[data-auth-bare]]:static group-has-[[data-auth-bare]]:mr-auto group-has-[[data-auth-bare]]:mt-5 group-has-[[data-auth-bare]]:ml-5">
      <span aria-hidden="true" className="relative flex h-10 w-10 items-center justify-center rounded-[14px] bg-[var(--color-surface)] shadow-[var(--shadow-sm)]">
        <svg viewBox="0 0 24 24" className="h-6 w-6">
          <path
            className="fill-[var(--color-sage)]"
            d="M12 21s-6.7-4.4-9.3-8.1C.8 10.2 1.6 6.4 4.9 5.3c2-.7 4.1.1 5.3 1.8L12 9l1.8-1.9c1.2-1.7 3.3-2.5 5.3-1.8 3.3 1.1 4.1 4.9 2.2 7.6C18.7 16.6 12 21 12 21z"
          />
          {/* The leaf vein: the forest half of the mark. */}
          <path className="fill-none stroke-[var(--color-accent)]" strokeWidth="1.6" strokeLinecap="round" d="M12 19.5V10.5M12 14l3-2.5" />
        </svg>
        <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-[var(--color-highlight)]" />
      </span>
      <span className="font-heading text-xl font-bold text-[var(--color-accent)]">{appName}</span>
    </div>
  );
}

/** Render inside an AuthShell for the short illustration field (forms). */
export function AuthCompact() {
  return <span data-auth-compact hidden />;
}

/** Render inside an AuthShell for the mark row only (the PIN pad). */
export function AuthBare() {
  return <span data-auth-bare hidden />;
}
