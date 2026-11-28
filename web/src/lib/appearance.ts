// "Tampilan" (appearance) preference, per device.
//
// Stored in a cookie rather than localStorage so the server can render the
// right theme on the first paint: the [locale] layout reads it and puts the
// `.light` class on <html>, which globals.css uses to opt out of the dark
// tokens. No flash of dark-then-light on load. Not account data, so it never
// reaches the API.
//
// Light is the default: with no cookie the page stays light even when the
// phone is in dark mode. Only "system" is stored.

export const APPEARANCE_COOKIE = "cl_appearance";

/** "light" always stays light (default); "system" follows the phone. */
export type Appearance = "light" | "system";

// The system bar takes the surface colour (DESIGN.md §8.11). These mirror
// --color-surface in globals.css (light and dark); viewport metadata can't
// read CSS variables.
export const THEME_COLOR_LIGHT = "#FFFFFF";
export const THEME_COLOR_DARK = "#1D221E";

// A year; the choice is a device preference, not a session.
const MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

export function parseAppearance(value: string | undefined): Appearance {
  return value === "system" ? "system" : "light";
}

/** Client only: persist the choice and apply it to the open page at once. */
export function applyAppearance(appearance: Appearance): void {
  if (appearance === "system") {
    document.cookie = `${APPEARANCE_COOKIE}=system; path=/; max-age=${MAX_AGE_SECONDS}; samesite=lax`;
  } else {
    document.cookie = `${APPEARANCE_COOKIE}=; path=/; max-age=0; samesite=lax`;
  }
  document.documentElement.classList.toggle("light", appearance === "light");
}
