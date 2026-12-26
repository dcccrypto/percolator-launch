import "@/lib/polyfills";
import { AutoSignIn } from "@/components/wallet/AutoSignIn";
import { ConnectionBar } from "@/components/layout/ConnectionBar";
import type { Metadata } from "next";
import localFont from "next/font/local";
import Script from "next/script";
import { RUNTIME_CONFIG_PATH } from "@/lib/price-ws-url";
import { isLeanEngine, leanDeploymentInline, leanDeploymentUrl } from "@/lib/engine/config";
import { bootScript } from "@/lib/engine/snapshot";
import "./globals.css";
import { Providers } from "./providers";
import { Header } from "@/components/layout/Header";
import { Footer } from "@/components/layout/Footer";
import { MobileBottomNav } from "@/components/layout/MobileBottomNav";
import { TickerBanner } from "@/components/layout/TickerBanner";
import { WalletChrome } from "@/components/layout/WalletChrome";
import { MusicPlayer } from "@/components/ui/MusicPlayer";
import { MainnetBetaBanner } from "@/components/layout/MainnetBetaBanner";
import { MaintenanceBanner } from "@/components/layout/MaintenanceBanner";
import { BetaGateBanner } from "@/components/beta/BetaGateBanner";
import { ChromeGate } from "@/components/layout/ChromeGate";
import { JsonLd } from "@/components/seo/JsonLd";
import { organizationSchema, websiteSchema } from "@/lib/structured-data";
import { isDevnetV22Enabled } from "@/lib/v22/flag";
import { VercelAnalytics } from "@/components/analytics/VercelAnalytics";
import { GoogleAnalytics } from "@/components/analytics/GoogleAnalytics";
import { CloudflareAnalytics } from "@/components/analytics/CloudflareAnalytics";
import { SignGuardLine } from "@/components/v22/SignGuardLineLazy";
import { BuildTag } from "@/components/v22/BuildTag";

// Geist (sans), Inter Tight, Geist Mono, and Space Grotesk removed — they were
// never rendered (fallback-only entries in globals.css's font stacks, sitting
// behind fonts that next/font self-hosts and therefore always loads). Down to
// the 2 families actually painted on screen:
//   JetBrains Mono  → --font-sans, --font-mono (the body/data font)
//   Outfit          → --font-display (headings, OG image wordmark)
// Self-hosted (next/font/local), full glyph sets, one variable WOFF2 per family
// (OFL; see app/fonts/OFL-*.txt). No build-time or runtime fetch of Google Fonts.
const jetbrainsMono = localFont({ src: "./fonts/JetBrainsMono-VF.woff2", variable: "--font-jetbrains-mono", weight: "100 800", style: "normal", display: "swap" });
const outfit = localFont({ src: "./fonts/Outfit-VF.woff2", variable: "--font-outfit", weight: "100 900", style: "normal", display: "swap" });

// globals.css's font stacks still reference --font-geist-mono / --font-space-grotesk
// as the (now-dropped) fallback link before the final generic keyword — alias them
// to the fonts we kept instead of touching that file, so var() never resolves to
// the guaranteed-invalid value (which would blank out the *entire* font-family
// declaration at computed-value time, not just skip the missing link).
const fontVarAliases = {
  "--font-geist-mono": "var(--font-jetbrains-mono)",
  "--font-space-grotesk": "var(--font-outfit)",
} as React.CSSProperties;

export const metadata: Metadata = {
  // Canonical host is percolator.trade — percolatorlaunch.com 301s to it.
  // metadataBase MUST be the live host so og:image / twitter:image resolve to a
  // direct 200 (X's card renderer won't follow a 301 on the image URL, which
  // left the card image blank).
  metadataBase: new URL("https://percolator.trade"),
  // `default` is the home-page title; `template` appends " | Percolator" to any
  // bare title set by a child route segment (see lib/seo.ts → pageMetadata).
  title: {
    default: "Percolator | Permissionless Perpetual Markets on Solana",
    template: "%s | Percolator",
  },
  description: "Launch and trade perpetual futures for any Solana token. Fully on-chain, permissionless, transparent.",
  keywords: ["Solana", "perpetual futures", "DeFi", "trading", "perps", "on-chain"],
  applicationName: "Percolator",
  alternates: { canonical: "/" },
  icons: {
    icon: '/icon.png',
    apple: '/icon.png',
  },
  openGraph: {
    url: "https://percolator.trade",
    siteName: "Percolator",
    title: "Percolator - Permissionless Perps on Solana",
    description: "Launch and trade perpetual futures for any Solana token.",
    type: "website",
    locale: "en_US",
  },
  twitter: {
    card: "summary_large_image",
    site: "@PercolatorTrade",
    title: "Percolator - Permissionless Perps on Solana",
    description: "Launch and trade perpetual futures for any Solana token.",
  },
  robots: {
    index: true,
    follow: true,
    googleBot: { index: true, follow: true },
  },
  // GSC verification — set NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION in Vercel env.
  // Renders <meta name="google-site-verification" …> only when present.
  verification: process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION
    ? { google: process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION }
    : undefined,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning data-scroll-behavior="smooth" className={`${jetbrainsMono.variable} ${outfit.variable}`} style={fontVarAliases}>
      <head>
        {/* suppressHydrationWarning: browsers blank the nonce content attribute after
            parsing (nonce hiding), so React's hydration diff always sees nonce="" vs
            the server value and logs a mismatch error on every load. The nonce itself
            still applies — only the noisy warning is suppressed. */}
        <script
          suppressHydrationWarning
          dangerouslySetInnerHTML={{
            __html: `
              try {
                var t = localStorage.getItem('pco-theme');
                if (t !== 'dark' && t !== 'light') t = 'dark';
                document.documentElement.setAttribute('data-theme', t);
              } catch(e) {
                document.documentElement.setAttribute('data-theme', 'dark');
              }
            `,
          }}
        />
        {/* The price-WS URL resolved at request time (lib/price-ws-url.ts): runs before hydration so the price store
            and charts connect to the CURRENT feed, not the URL inlined at build time. If it fails to load (e.g. the
            playground gate answers 401 on /locked), the client falls back to NEXT_PUBLIC_WS_URL. */}
        {isLeanEngine() ? (
          // Lean builds (ux-speed-1223): no price feed, so the blocking request to /api/runtime-config (a serverless call before hydration, 0.3-1.2 s) is not made; the
          // client reads the build-time NEXT_PUBLIC_WS_URL (unset on Lean = feed off), the value the route answered with. The same head script starts the two
          // fetches the first reads need (deployment manifest, first-read snapshot) before the JS is parsed (lib/engine/snapshot.ts).
          <script id="lean-boot" dangerouslySetInnerHTML={{ __html: bootScript(leanDeploymentInline() ? undefined : leanDeploymentUrl()) }} />
        ) : (
          <Script id="percolator-runtime-config" src={RUNTIME_CONFIG_PATH} strategy="beforeInteractive" />
        )}
        {/* Network hints: token logos are fetched cross-origin (next/image
            unoptimized), so resolve/warm the logo CDN's connection early.
            Cheap and safe — a no-op when unused. */}
        <link rel="dns-prefetch" href="https://assets.coingecko.com" />
        <link rel="preconnect" href="https://assets.coingecko.com" crossOrigin="anonymous" />
        <link rel="dns-prefetch" href="https://coin-images.coingecko.com" />
        <link rel="preconnect" href="https://coin-images.coingecko.com" crossOrigin="anonymous" />
        <link rel="dns-prefetch" href="https://cdn.dexscreener.com" />
      </head>
        <body suppressHydrationWarning className="min-h-screen antialiased">
        <JsonLd data={[organizationSchema(), websiteSchema()]} />
        <Providers>
          <AutoSignIn />
          <div className="relative z-[1] flex min-h-screen flex-col">
            {/* this branch is only the older test build: it stays up for the money that is still in it */}
            <p data-testid="older-build" role="note" className="w-full border-b border-[var(--warning)]/30 bg-[var(--warning)]/10 px-4 py-2 text-center text-[13px] font-medium text-[var(--warning)]">
              Older test build. Take your test money out here; new markets are on <a className="underline underline-offset-2" href="https://devnet.percolator.trade">the new address</a>.
            </p>
            <MaintenanceBanner />
            <BetaGateBanner />
            <ChromeGate>
              <TickerBanner />
              <MainnetBetaBanner />
            </ChromeGate>
            <ChromeGate hideOn={["/locked"]}>
              <Header />
              <ConnectionBar />
            </ChromeGate>
            <ChromeGate>
              {/* PositionsBar + LiquidationAlert + ClosedPositionNotice, loaded once a wallet connects. */}
              <WalletChrome />
            </ChromeGate>
            <main className="flex-1 pb-[60px] md:pb-0">{children}</main>
            <ChromeGate hideOn={["/locked"]}>
              <Footer />
              <MobileBottomNav />
            </ChromeGate>
          </div>
          <ChromeGate>
            <MusicPlayer />
          </ChromeGate>
        </Providers>
        <GoogleAnalytics />
        <CloudflareAnalytics />
        {/* v2.2 QA NB-2: debug line for a refused / declined signature request (renders nothing otherwise). */}
        {isDevnetV22Enabled() && <SignGuardLine />}
        {isDevnetV22Enabled() && <BuildTag />}
        <VercelAnalytics />
      </body>
    </html>
  );
}
