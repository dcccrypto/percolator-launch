import "@/lib/polyfills";
import { AutoSignIn } from "@/components/wallet/AutoSignIn";
import type { Metadata } from "next";
import localFont from "next/font/local";
import Script from "next/script";
import { RUNTIME_CONFIG_PATH } from "@/lib/price-ws-url";
import { isLeanEngine, leanDeploymentInline, leanDeploymentUrl } from "@/lib/engine/config";
import { bootScript } from "@/lib/engine/snapshot";
import { headBars } from "@/lib/tv/lean/head-bars";
import "./globals.css";
import { Providers } from "./providers";
import {
  BetaGateBanner,
  ConnectionBar,
  Footer,
  Header,
  MainnetBetaBanner,
  MaintenanceBanner,
  MobileBottomNav,
  MusicPlayer,
  TickerBanner,
  WalletChrome,
} from "@/components/layout/LegacyChrome";
import dynamic from "next/dynamic";
import { ChromeGate } from "@/components/layout/ChromeGate";
import { JsonLd } from "@/components/seo/JsonLd";
import { organizationSchema, websiteSchema } from "@/lib/structured-data";
import { isDevnetV22Enabled } from "@/lib/v22/flag";
import { VercelAnalytics } from "@/components/analytics/VercelAnalytics";
import { GoogleAnalytics } from "@/components/analytics/GoogleAnalytics";
import { CloudflareAnalytics } from "@/components/analytics/CloudflareAnalytics";
import { WhenQuiet } from "@/components/analytics/WhenQuiet";
import { SignGuardLine } from "@/components/v22/SignGuardLineLazy";
import { BuildTag } from "@/components/v22/BuildTag";

// The Lean app's own frame. Its code is not in the first load of a build of the older engine.
const Shell = dynamic(() => import("@/components/lean/shell/Shell").then((m) => m.Shell));

// One family, Geist, self-hosted (next/font/local, OFL: app/fonts/OFL-Geist.txt): words and figures, the digits of one width. No fetch of Google Fonts at build or run time.
// Two files cut from the one (pyftsubset, same widths): the first is what our pages are written in and is loaded with the page (28 of 68 KB); the browser fetches the second only when a page has one of its characters.
const geist = localFont({ src: "./fonts/Geist-Latin.woff2", variable: "--font-geist-latin", weight: "100 900", style: "normal", display: "swap", declarations: [{ prop: "unicode-range", value: "U+0020-007E, U+00A0-00AC, U+00AE-00FF, U+0131, U+0152-0153, U+02C6, U+02DA, U+02DC, U+2013-2014, U+2018-201A, U+201C-201E, U+2020-2022, U+2026, U+2028-2029, U+2030, U+2032-2033, U+2039-203A, U+2044, U+2070, U+2074-2079, U+2080-2089, U+20AC, U+2122, U+2190-2193, U+2196-2199, U+2212, U+2248, U+2260, U+2264-2265, U+25B2, U+25BC" }] });
const geistMore = localFont({ src: "./fonts/Geist-More.woff2", variable: "--font-geist-more", weight: "100 900", style: "normal", display: "swap", preload: false, adjustFontFallback: false, declarations: [{ prop: "unicode-range", value: "U+0100-0113, U+0116-012B, U+012E-0130, U+0132-0137, U+0139-013E, U+0141-0148, U+014A-014D, U+0150-0151, U+0154-017E, U+018F, U+0192, U+01A0-01A1, U+01AF-01B0, U+01CD-01CE, U+01E4-01E9, U+0218-021B, U+0237, U+0259, U+02B9, U+02BC, U+02C7-02C8, U+02D8-02D9, U+02DB, U+02DD, U+0300-0304, U+0306-030C, U+0312, U+031B, U+0323, U+0326-0328, U+0335-0338, U+039B, U+03A9, U+03BB-03BC, U+03C0, U+0400-045F, U+0462-0463, U+046A-046B, U+0472-0475, U+0490-0493, U+0496-0497, U+049A-049B, U+04A2-04A3, U+04AE-04B3, U+04B6-04B7, U+04BA-04BB, U+04C0, U+04CF, U+04D8-04D9, U+04E2-04E3, U+04E8-04E9, U+04EE-04EF, U+0E3F, U+1E20-1E21, U+1E80-1E85, U+1E9E, U+1EA0-1EF9, U+20AA, U+20B1, U+20B4, U+20B9, U+20BD, U+2116-2117, U+2126, U+2153-2155, U+215B-215E, U+2194-2195, U+219D, U+21A9-21AA, U+21B0-21B1, U+21B3-21B5, U+21E4-21E5, U+21E7, U+2202, U+2206, U+220F, U+2211, U+221A, U+221E, U+222B, U+2236, U+2460-2468, U+24EA, U+24FF, U+25B3, U+25B6-25B7, U+25BD, U+25C0-25C1, U+25CA-25CC, U+25CF, U+2639-263A, U+2776-277E, U+3003, U+301C, U+A78B-A78C, U+F8FF, U+FB01-FB02" }] });

// what a shared link says; the Lean build says what its own start page and sharing picture say
const lean = isLeanEngine();
const LEAN_LINE = "Trade Solana tokens with leverage, or launch a market for one. Devnet, test money.";
const shareTitle = lean ? "Percolator: trade Solana tokens with leverage" : "Percolator - Permissionless Perps on Solana";
const shareLine = lean ? LEAN_LINE : "Launch and trade perpetual futures for any Solana token.";

export const metadata: Metadata = {
  // Canonical host is percolator.trade — percolatorlaunch.com 301s to it.
  // metadataBase MUST be the live host so og:image / twitter:image resolve to a
  // direct 200 (X's card renderer won't follow a 301 on the image URL, which
  // left the card image blank).
  metadataBase: new URL("https://percolator.trade"),
  // `default` is the home-page title; `template` appends " | Percolator" to any
  // bare title set by a child route segment (see lib/seo.ts → pageMetadata).
  title: {
    default: lean ? "Percolator | Trade Solana tokens with leverage" : "Percolator | Permissionless Perpetual Markets on Solana",
    template: "%s | Percolator",
  },
  description: lean ? LEAN_LINE : "Launch and trade perpetual futures for any Solana token. Fully on-chain, permissionless, transparent.",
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
    title: shareTitle,
    description: shareLine,
    type: "website",
    locale: "en_US",
  },
  twitter: {
    card: "summary_large_image",
    site: "@PercolatorTrade",
    title: shareTitle,
    description: shareLine,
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
    <html lang="en" suppressHydrationWarning data-scroll-behavior="smooth" className={`${geist.variable} ${geistMore.variable}`}>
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
          <script id="lean-boot" dangerouslySetInnerHTML={{ __html: bootScript(leanDeploymentInline() ? undefined : leanDeploymentUrl(), headBars()) }} />
        ) : (
          <Script id="percolator-runtime-config" src={RUNTIME_CONFIG_PATH} strategy="beforeInteractive" />
        )}
        {/* Network hints for the older engine, whose token logos come from these hosts. Lean shows token pictures from its own address (/api/lean/token-icon): two handshakes with strangers would only stand in the way of the page. */}
        {lean ? null : (
          <>
            <link rel="dns-prefetch" href="https://assets.coingecko.com" />
            <link rel="preconnect" href="https://assets.coingecko.com" crossOrigin="anonymous" />
            <link rel="dns-prefetch" href="https://coin-images.coingecko.com" />
            <link rel="preconnect" href="https://coin-images.coingecko.com" crossOrigin="anonymous" />
            <link rel="dns-prefetch" href="https://cdn.dexscreener.com" />
          </>
        )}
      </head>
        <body suppressHydrationWarning className="antialiased">
        <JsonLd data={[organizationSchema(), websiteSchema()]} />
        <Providers>
          <AutoSignIn />
          {isLeanEngine() ? <Shell>{children}</Shell> : (
            <>
              <div className="relative z-[1] flex min-h-screen flex-col">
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
            </>
          )}
        </Providers>
        <WhenQuiet><GoogleAnalytics /><CloudflareAnalytics /></WhenQuiet>
        {/* v2.2 QA NB-2: debug line for a refused / declined signature request (renders nothing otherwise). */}
        {isDevnetV22Enabled() && <SignGuardLine />}
        {isDevnetV22Enabled() && <BuildTag />}
        <VercelAnalytics />
      </body>
    </html>
  );
}
