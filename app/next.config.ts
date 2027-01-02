import type { NextConfig } from "next";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";
import { stripPublicRpcKeys } from "./lib/public-env-guard";
import { tvAheadFiles } from "./lib/tv/files";

// S3-C10: never inline an RPC API key into the browser bundle (see lib/public-env-guard.ts).
// Runs before the config object below is read, i.e. before any NEXT_PUBLIC_* is inlined.
stripPublicRpcKeys();
// withSentryConfig disabled — its build-time instrumentation is not Turbopack-
// compatible (Next 16 builds with Turbopack) and injects Node-only code into the
// Edge middleware bundle, which Vercel rejects at deploy ("referencing unsupported
// modules"). See the export at the bottom of this file.
// import { withSentryConfig } from "@sentry/nextjs";

/** Commit SHA used as the Sentry release (scripts/sentry-sourcemaps.mjs uses the same rule). */
function sentryRelease(): string {
  const v = process.env.VERCEL_GIT_COMMIT_SHA?.trim() || process.env.SENTRY_RELEASE?.trim();
  if (v) return v;
  try {
    return execSync("git rev-parse HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    return "";
  }
}

/**
 * TradingView Advanced Charts availability, decided at BUILD time.
 *
 * `scripts/fetch-tv-library.mjs` (run by `pnpm build`) unpacks the licensed
 * library into public/charting_library/ when TV_LIBRARY_TOKEN is set. The
 * library is never committed (public repo — licence), so builds without the
 * token (fork PRs, CI's bare `next build`, most local dev) have no library and
 * the trade page renders the built-in lightweight-charts chart instead. The
 * version is inlined into the client bundle so the page never requests a
 * loader that was not deployed.
 */
function tvLibraryVersion(): string {
  const dir = path.join(process.cwd(), "public", "charting_library");
  try {
    if (!existsSync(path.join(dir, "charting_library.standalone.js"))) return "";
    if (!existsSync(path.join(dir, "sameorigin.html"))) return "";
    const v = JSON.parse(readFileSync(path.join(dir, ".percolator-version.json"), "utf8")) as { tag?: unknown };
    return typeof v.tag === "string" ? v.tag : "";
  } catch {
    return "";
  }
}

/**
 * The same-origin chart iframe document (/charting_library/sameorigin.html) is a
 * static file that gets its CSP here (middleware.ts leaves the CSP header alone for
 * /charting_library/ so this one is not replaced by the app-wide policy). It only
 * loads the library's own same-origin bundles; the datafeed runs in the parent
 * page.
 *  - No 'unsafe-eval': the bundles were checked (2026-10-03, v32.2.0) and the chart
 *    runs with zero securitypolicyviolation events under this policy.
 *  - script-src 'unsafe-inline': the loader writes a few bootstrap <script>s into
 *    the iframe (featureset/locale/theme setup). Same allowance the app page's own
 *    CSP already makes (middleware.ts); the iframe document holds no user content.
 *  - style-src 'unsafe-inline': the library injects inline styles and does not
 *    support nonce-based style-src.
 */
const TV_FRAME_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-ancestors 'self'",
  "object-src 'none'",
  "base-uri 'self'",
].join("; ");

// `eslint`/`typescript` are valid next.config runtime keys, but this @types/next
// version omits them from the NextConfig type — hence the `as NextConfig` cast below.
/** Lean engine build (NEXT_PUBLIC_PERCOLATOR_ENGINE=lean): only then is the browser Buffer polyfill routed to the `buffer` package (BigInt accessors). A default (rust) build keeps Next's own polyfill, exactly as before. */
const LEAN_BUILD = process.env.NEXT_PUBLIC_PERCOLATOR_ENGINE?.trim().toLowerCase() === "lean";

const nextConfig = {
  env: {
    NEXT_PUBLIC_TV_LIBRARY_VERSION: tvLibraryVersion(),
    NEXT_PUBLIC_TV_AHEAD: tvLibraryVersion() ? tvAheadFiles(path.join(process.cwd(), "public", "charting_library", "bundles")) : "",
    // v2.2 preview build tag (components/v22/BuildTag.tsx): public commit + deployment ids only, no secrets.
    NEXT_PUBLIC_BUILD_SHA: (process.env.VERCEL_GIT_COMMIT_SHA ?? "").slice(0, 9),
    // Sentry release = full commit SHA (Vercel, else local git). Public, no secret.
    NEXT_PUBLIC_SENTRY_RELEASE: sentryRelease(),
    NEXT_PUBLIC_BUILD_DEPLOYMENT: process.env.VERCEL_DEPLOYMENT_ID ?? "",
  },
  // Browser source maps only when this build will upload them to Sentry (scripts/sentry-sourcemaps.mjs
  // uploads then deletes them from .next/static, so they are never served).
  productionBrowserSourceMaps: !!process.env.SENTRY_AUTH_TOKEN,
  // Playground is a fast-moving devnet contributor app: don't let a lint warning block
  // `next build` (Vercel already builds this way).
  eslint: { ignoreDuringBuilds: true },
  // v18 migration (2026-09-22): type errors now FAIL the build so it honestly reflects
  // the write path — the whole app is tsc-clean under @percolatorct/sdk@6.0.0. If a
  // future SDK bump breaks types, the build should surface it rather than ship broken
  // instruction wires. (Was `ignoreBuildErrors: true` while the v18 write wire was WIP.)
  typescript: { ignoreBuildErrors: false },
  // Allow loading the dev server from the LAN IP (e.g. phone on the same WiFi).
  // Next 16 blocks /_next/* dev resources from non-localhost origins by default,
  // which makes the page render blank when accessed via an IP. Dev-only setting.
  // Dev-only. Next blocks cross-origin requests to /_next/* dev resources, so a
  // dev server reached over anything other than localhost serves the HTML but no
  // JS chunks — i.e. a blank page. "100.*" covers Tailscale's CGNAT range
  // (100.64.0.0/10), which is how the dev server is reachable from a phone or a
  // second machine when the LAN interface is firewalled.
  allowedDevOrigins: [
    "192.168.1.42",
    "192.168.1.*",
    "100.98.227.2", // Tailscale (tailnet) address of the dev machine
    "100.64.*",
    "localhost",
    "127.0.0.1",
  ],
  // @solana/kit must be transpiled: its browser export resolves to an ESM .mjs file
  // that webpack includes verbatim, causing "Unexpected token 'export'" in production bundles.
  transpilePackages: ["@percolator/sdk", "@solana/kit"],
  // Tree-shake named imports out of large barrel packages so only the used
  // members land in the bundle. @solana/wallet-adapter-wallets re-exports ~36
  // adapters but we use one (Solflare); spl-token / wallet-adapter-react are
  // wide barrels too. Behavior-identical — pure build-time import rewriting.
  experimental: {
    optimizePackageImports: [
      "@solana/wallet-adapter-wallets",
      "@solana/wallet-adapter-react",
      "@solana/spl-token",
    ],
    // Client Router Cache lifetime for prefetched routes. Next 15+ defaults
    // `dynamic` to 0, which silently defeats <Link prefetch={true}> on dynamic
    // routes: the full /trade/[slab] RSC payload IS prefetched when a market
    // row enters the viewport, then discarded as instantly-stale, so the
    // click pays the whole server round-trip again behind the loading.tsx
    // skeleton (~0.6-1.3s measured). 300s matches fetchMarketMeta's own
    // `revalidate: 300` — the payload is a static shell + metadata; all live
    // trading data is fetched client-side after mount, so a minutes-old
    // router-cache entry costs nothing in freshness.
    staleTimes: { dynamic: 300, static: 300 },
  },
  async headers() {
    // Security headers are set here as a baseline. CSP is NOT set here because
    // middleware.ts handles it with per-request nonce generation. When both
    // next.config and middleware set CSP, browsers intersect them (most
    // restrictive wins), which can cause unexpected blocking.
    return [
      {
        source: "/(.*)",
        headers: [
          // Clickjacking protection — SAMEORIGIN allows Privy embedded wallet iframes
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          // An address that is given to a few people only (a test build): no search engine may list it
          ...(process.env.LEAN_UNLISTED === "1" ? [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] : []),
          // MIME sniffing protection
          { key: "X-Content-Type-Options", value: "nosniff" },
          // Referrer control
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          // HSTS: enforce HTTPS for 2 years (defense-in-depth alongside middleware)
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
          // Disable browser features not used by a DApp
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(), usb=(), bluetooth=()",
          },
        ],
      },
      // TradingView library (build-time fetched, see tvLibraryVersion above).
      {
        source: "/charting_library/:path*",
        headers: [
          { key: "Content-Security-Policy", value: TV_FRAME_CSP },
          // The loader + iframe page reference hashed bundle names: keep them fresh.
          { key: "Cache-Control", value: "public, max-age=0, must-revalidate" },
        ],
      },
      {
        // Content-hashed file names — safe to cache forever.
        source: "/charting_library/bundles/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=31536000, immutable" }],
      },
      // The first data of three pages, asked for as soon as the answer's headers are in: the <head> script that takes it runs only after the style sheets (lib/engine/snapshot.ts).
      // A header and not a <link> in the page: the router fetches pages ahead from other pages, and a <link> there would be acted on; a header is only on a page that is opened.
      ...(LEAN_BUILD ? [["/create", "/api/lean/qualifying"], ["/stake", "/api/lean/snapshot?funds=1"], ["/trade/:slab([1-9A-HJ-NP-Za-km-z]{32,44})", "/api/lean/snapshot?head=:slab", "/api/lean/snapshot?bars=:slab"]].map(([source, ...files]) => ({
        source: source!,
        // and only on an answer to opening the page: the browser acts on this header for a page fetched ahead too. And only to an engine that hands such an answer to the script's
        // fetch: WebKit (every browser on an iPhone) asks a second time, so there the <head> script asks alone (lib/engine/snapshot.ts earlyScript)
        has: [{ type: "header" as const, key: "sec-fetch-dest", value: "document" }, { type: "header" as const, key: "user-agent", value: ".*(Chrome|Firefox)/.*" }],
        headers: [{ key: "Link", value: files.map((file) => `<${file}>; rel=preload; as=fetch; crossorigin=anonymous`).join(", ") }],
      })) : []),
      // Unhashed public/ assets (art, icons, audio, PnL card art): next start / Vercel serve them
      // with max-age=0, so every page view revalidated each one (a 304 round trip apiece). An hour
      // of browser cache plus a day of stale-while-revalidate; a replaced file shows within the hour.
      // Not token-metadata/ (read by wallets/explorers) or tv-theme/ (own rule below).
      ...["/landing/:path*", "/images/:path*", "/icons/:path*", "/audio/:path*", "/pnl-cards/:path*"].map((source) => ({
        source,
        headers: [{ key: "Cache-Control", value: "public, max-age=3600, stale-while-revalidate=86400" }],
      })),
      {
        source: "/tv-theme/:path*",
        headers: [{ key: "Cache-Control", value: "public, max-age=300, must-revalidate" }],
      },
    ];
  },
  turbopack: {
    resolveAlias: {
      // The test-only wallet adapter is bundled only when the build sets NEXT_PUBLIC_E2E_TEST_WALLET=1: dead-code elimination of
      // the guarded require is not enough (the module is still emitted), so the import itself is pointed at a stub otherwise.
      // Guarded on the built output by scripts/check-bundle-e2e-wallet.mjs.
      ...(process.env.NEXT_PUBLIC_E2E_TEST_WALLET === "1" ? {} : { "@/lib/e2e/test-wallet": "./lib/e2e/test-wallet-off.ts" }),
      buffer: "buffer",
      // With no browser DSN at build time Sentry is never started (lib/obs/scrub.ts buildSentryOptions), and its library was still in every page's first code. The browser then gets
      // empty stand-ins; set NEXT_PUBLIC_SENTRY_DSN and the build takes the library again. The server is not touched.
      ...(LEAN_BUILD && !process.env.NEXT_PUBLIC_SENTRY_DSN?.trim() ? { "@sentry/nextjs": { browser: "./lib/obs/sentry-off.ts" } } : {}),
      // Next's own browser Buffer polyfill (next/dist/compiled/buffer) has no BigInt accessors, and a free `Buffer` in client code is bound
      // to it, not to the `buffer` alias above. The vendored companion clients in @percolator/lean call Buffer.readBigUInt64LE /
      // writeBigUInt64LE (217 calls), so the polyfill is routed to the `buffer` package (>= 6, all BigInt methods).
      // Guarded by __tests__/engine/browser-bundle.test.ts and, on the built output, scripts/check-bundle-buffer.mjs.
      ...(LEAN_BUILD ? { "next/dist/compiled/buffer": "buffer" } : {}),
    },
  },
  async redirects() {
    return [
      // GH#1552: /markets/[slab] only works client-side (intercepting route).
      // Direct navigation / refresh hits the server where no page exists → 404.
      // Permanent redirect to the canonical /trade/[slab] route.
      {
        source: "/markets/:slab",
        destination: "/trade/:slab",
        permanent: true,
      },
      // Pages people type or link that this app answers elsewhere (were a 404): not permanent, so they can move later.
      { source: "/docs", destination: "/developers", permanent: false },
      { source: "/launch", destination: "/create", permanent: false },
      { source: "/risk", destination: "/earn/risk", permanent: false },
      { source: "/liquidations", destination: "/analytics", permanent: false },
    ];
  },
  // No rewrites: every /api/* route is served by this app (2026-10-01). The percolator-api proxy
  // rewrites pointed at a retired service ("Application not found") and, as afterFiles rewrites,
  // also SHADOWED the in-app dynamic routes (/api/funding/[slab]); see app/api/*/route.ts.
  webpack: (config, { isServer, webpack }) => {
    if (!isServer) {
      config.resolve.fallback = {
        ...config.resolve.fallback,
        crypto: false,
        stream: false,
        fs: false,
        path: false,
        os: false,
      };
      // Webpack builds (`next build --webpack`): free `Buffer` is the `buffer` package (>= 6, BigInt accessors), see turbopack.resolveAlias.
      if (LEAN_BUILD) config.plugins.push(new webpack.ProvidePlugin({ Buffer: ["buffer", "Buffer"] }));
      if (process.env.NEXT_PUBLIC_E2E_TEST_WALLET !== "1") config.resolve.alias = { ...config.resolve.alias, "@/lib/e2e/test-wallet$": path.join(process.cwd(), "lib/e2e/test-wallet-off.ts") };
      // Next.js aliases browser `require('buffer')` to its own compiled
      // polyfill at node_modules/next/dist/compiled/buffer/index.js,
      // which is missing Node 12+ BigInt methods (writeBigUInt64LE etc.).
      // That breaks spl-token's createExecuteInstruction on the transfer-
      // hook path. We DON'T try to override that alias here anymore —
      // earlier attempts (plain resolve.alias, NormalModuleReplacement-
      // Plugin) proved ineffective against Next's internal fallback.
      // Instead, app/hooks/useTransferPositionNft.ts builds the Execute
      // ix by hand via DataView, avoiding Buffer.writeBigUInt64LE
      // altogether. No bundler hack required.
    }
    return config;
  },
} as NextConfig;

// Export the config directly, WITHOUT Sentry's build wrapper. withSentryConfig
// auto-instruments the middleware/edge bundle, but under Turbopack (Next 16's
// default builder) that instrumentation injects Node-only code into middleware.js
// → Vercel deploy fails with 'Edge Function "middleware" referencing unsupported
// modules'. Sentry was already non-functional under Turbopack (see the build-log
// deprecation warnings) and is optional telemetry for this devnet playground.
// Runtime Sentry.init in sentry.*.config.* is unaffected. Re-wrap with
// withSentryConfig only once Sentry supports Turbopack (or the build returns to webpack).
export default nextConfig;
