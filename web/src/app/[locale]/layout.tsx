import { NextIntlClientProvider } from "next-intl";
import { getMessages, setRequestLocale } from "next-intl/server";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { locales, type Locale } from "@/i18n";
import { Toaster } from "@/components/ui/Toaster";
import { bodyClassName, htmlClassName } from "../fonts";
import type { Viewport } from "next";
import {
  APPEARANCE_COOKIE,
  THEME_COLOR_DARK,
  THEME_COLOR_LIGHT,
  parseAppearance,
} from "@/lib/appearance";

interface LocaleLayoutProps {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}

async function readAppearance() {
  return parseAppearance((await cookies()).get(APPEARANCE_COOKIE)?.value);
}

// The system bar follows the page: light by default, and dark only for
// devices that chose "Ikuti pengaturan HP" while the phone is in dark mode.
export async function generateViewport(): Promise<Viewport> {
  if ((await readAppearance()) === "light") {
    return { themeColor: THEME_COLOR_LIGHT };
  }
  return {
    themeColor: [
      { media: "(prefers-color-scheme: light)", color: THEME_COLOR_LIGHT },
      { media: "(prefers-color-scheme: dark)", color: THEME_COLOR_DARK },
    ],
  };
}

export default async function LocaleLayout({
  children,
  params,
}: LocaleLayoutProps) {
  const { locale } = await params;

  if (!locales.includes(locale as Locale)) notFound();

  // Bind the [locale] segment to this request BEFORE anything renders.
  // Without it getRequestConfig sees an undefined requestLocale and falls back
  // to defaultLocale ("id"), so every server component rendered English routes
  // in Indonesian while the client provider below had the right messages.
  // This project has no middleware.ts, which is the other way to supply it.
  setRequestLocale(locale as Locale);

  const messages = await getMessages({ locale: locale as Locale });

  // Akun → Tampilan: light is the default and adds `.light`, which opts out
  // of the dark tokens in globals.css; only "Ikuti pengaturan HP" leaves it
  // off. Read here so the first paint is right.
  const appearance = await readAppearance();

  // This layout owns <html> so `lang` follows the route locale; screen readers
  // pick pronunciation from it (DESIGN.md §11).
  return (
    <html lang={locale} className={appearance === "light" ? `${htmlClassName} light` : htmlClassName}>
      <body className={bodyClassName}>
        <NextIntlClientProvider messages={messages}>
          {children}
          <Toaster />
        </NextIntlClientProvider>
      </body>
    </html>
  );
}