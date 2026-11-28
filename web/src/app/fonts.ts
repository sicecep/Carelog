import { Inter, Plus_Jakarta_Sans } from "next/font/google";

// DESIGN.md §3: Plus Jakarta Sans for headings, Inter for everything else.
// Both are variable fonts, so one file each covers the 400–700 weights.
// globals.css maps these variables to --font-heading / --font-sans.
const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  display: "swap",
});

const plusJakartaSans = Plus_Jakarta_Sans({
  variable: "--font-plus-jakarta-sans",
  subsets: ["latin"],
  display: "swap",
});

// Classes shared by every document shell that renders <html>: the [locale]
// root layout and the top-level not-found page.
export const htmlClassName = `${inter.variable} ${plusJakartaSans.variable} h-full antialiased`;
export const bodyClassName = "min-h-full flex flex-col";
