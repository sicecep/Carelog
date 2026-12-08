import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n.ts");

// Where /api/* and /healthz are proxied when the web app is reached directly
// (dev, or a phone over Tailscale). Rewrites are serialized at BUILD time, so
// set API_PROXY_TARGET before `pnpm build`/`pnpm dev`, e.g. in web/.env.local
// for the Tailscale address. In production Caddy routes /api/* to the Go API
// itself, so these rewrites are only a fallback there.
const DEFAULT_API_TARGET = "http://localhost:8080";

// LAN/Tailscale hosts allowed to reach the DEV server (real-phone testing).
// Comma-separated; ignored by `next start` and the standalone server.
const devOrigins = (process.env.DEV_ALLOWED_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

const nextConfig: NextConfig = {
  // Self-contained server bundle (.next/standalone) for deploying to a VPS
  // without node_modules. See docs/deploy.md.
  output: "standalone",
  allowedDevOrigins: devOrigins,
  async rewrites() {
    const apiTarget = process.env.API_PROXY_TARGET ?? DEFAULT_API_TARGET;
    return [
      {
        source: "/api/:path*",
        destination: `${apiTarget}/api/:path*`,
      },
      {
        source: "/healthz",
        destination: `${apiTarget}/healthz`,
      },
    ];
  },
  // Allow cross-origin images if needed (e.g., from ImageKit)
  images: {
    remotePatterns: [
      {
        protocol: "https",
        hostname: "ik.imagekit.io",
      },
    ],
  },
};

export default withNextIntl(nextConfig);
