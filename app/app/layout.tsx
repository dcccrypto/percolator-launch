import "@/lib/polyfills";
import { AutoSignIn } from "@/components/wallet/AutoSignIn";
import type { Metadata } from "next";
import localFont from "next/font/local";
import Script from "next/script";
import { RUNTIME_CONFIG_PATH } from "@/lib/price-ws-url";
import { isLeanEngine, leanDeploymentInline, leanDeploymentUrl } from "@/lib/engine/config";
import { bootScript, earlyScript } from "@/lib/engine/snapshot";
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
import { SHARE_IMAGES, SITE_URL, TEST_MONEY } from "@/lib/seo";
import { organizationSchema, websiteSchema } from "@/lib/structured-data";
import { isDevnetV22Enabled } from "@/lib/v22/flag";
import { VercelAnalytics } from "@/components/analytics/VercelAnalytics";
import { GoogleAnalytics } from "@/components/analytics/GoogleAnalytics";
import { CloudflareAnalytics } from "@/components/analytics/CloudflareAnalytics";
import { SignGuardLine } from "@/components/v22/SignGuardLineLazy";
import { BuildTag } from "@/components/v22/BuildTag";

// The Lean app's own frame. Its code is not in the first load of a build of the older engine.
const Shell = dynamic(() => import("@/components/lean/shell/Shell").then((m) => m.Shell));

// Three families, self-hosted (next/font/local, OFL: app/fonts/OFL-*.txt), variable WOFF2. No fetch of Google Fonts at build or run time.
//   Geist           --font-sans     words
//   JetBrains Mono  --font-mono     figures
//   Outfit          --font-display  the name, market names, page titles
// Each in two files with the same axes and features (cut by scripts/split-fonts.sh): the Latin letters, signs and arrows of our own pages come with the page; the rest (Latin Extended, Cyrillic, Greek,
// Vietnamese, rare signs) only where a page shows one. globals.css names the second before the first, for its own letters only.
const geist = localFont({ src: "./fonts/Geist-Variable.latin.woff2", variable: "--font-geist", weight: "100 900", style: "normal", display: "swap" });
const jetbrainsMono = localFont({ src: "./fonts/JetBrainsMono-VF.latin.woff2", variable: "--font-jetbrains-mono", weight: "100 800", style: "normal", display: "swap" });
const outfit = localFont({ src: "./fonts/Outfit-VF.latin.woff2", variable: "--font-outfit", weight: "100 900", style: "normal", display: "swap" });
const geistRest = localFont({ src: "./fonts/Geist-Variable.rest.woff2", variable: "--font-geist-rest", weight: "100 900", style: "normal", display: "swap", preload: false, adjustFontFallback: false, declarations: [{ prop: "unicode-range", value: "U+0100-0113, U+0116-012B, U+012E-0137, U+0139-013E, U+0141-0148, U+014A-014D, U+0150-017E, U+018F, U+0192, U+01A0-01A1, U+01AF-01B0, U+01CD-01CE, U+01E4-01E9, U+0218-021B, U+0237, U+0259, U+02B9, U+02BC, U+02C6-02C8, U+02D8-02DD, U+0300-0304, U+0306-030C, U+0312, U+031B, U+0323, U+0326-0328, U+0335-0338, U+039B, U+03A9, U+03BB-03BC, U+03C0, U+0400-045F, U+0462-0463, U+046A-046B, U+0472-0475, U+0490-0493, U+0496-0497, U+049A-049B, U+04A2-04A3, U+04AE-04B3, U+04B6-04B7, U+04BA-04BB, U+04C0, U+04CF, U+04D8-04D9, U+04E2-04E3, U+04E8-04E9, U+04EE-04EF, U+0E3F, U+1E20-1E21, U+1E80-1E85, U+1E9E, U+1EA0-1EF9, U+2028-2029, U+2030, U+2044, U+20AA, U+20B1, U+20B4, U+20B9, U+20BD, U+2116-2117, U+2126, U+2153-2155, U+215B-215E, U+219D, U+21A9-21AA, U+21B0-21B1, U+21B3-21B5, U+21E4-21E5, U+21E7, U+2202, U+2206, U+220F, U+2211, U+221A, U+221E, U+222B, U+2236, U+2460-2468, U+24EA, U+24FF, U+25B2-25B3, U+25B6-25B7, U+25BC-25BD, U+25C0-25C1, U+25CA-25CC, U+25CF, U+2639-263A, U+2776-277E, U+3003, U+301C, U+A78B-A78C, U+F8FF, U+FB01-FB02" }] });
const jetbrainsMonoRest = localFont({ src: "./fonts/JetBrainsMono-VF.rest.woff2", variable: "--font-jetbrains-mono-rest", weight: "100 800", style: "normal", display: "swap", preload: false, adjustFontFallback: false, declarations: [{ prop: "unicode-range", value: "U+000D, U+0100-0131, U+0134-017F, U+018F, U+0192, U+01A0-01A1, U+01AF-01B0, U+01CD-01CE, U+01E6-01E7, U+01EA-01EB, U+01F4-01F5, U+01FC-01FF, U+0218-021B, U+0232-0233, U+0237, U+0259, U+02B9-02BA, U+02BC, U+02C6-02C7, U+02C9, U+02D8-02DD, U+02F3, U+02F7, U+0300-0304, U+0306-030C, U+030F, U+0312, U+031B, U+0323, U+0325-0328, U+0336, U+0338, U+0374-0375, U+037E, U+0384-038A, U+038C, U+038E-03A1, U+03A3-03CF, U+03D7, U+0401-040C, U+040E-044F, U+0451-045C, U+045E-045F, U+0490-0491, U+04AE-04AF, U+04E8-04E9, U+1E80-1E85, U+1E9E, U+1EA0-1EF9, U+2024, U+2030, U+2044, U+20AB, U+20AE, U+20BD, U+20BF, U+2113, U+2115-2116, U+212E, U+21E7, U+2200, U+2202-2203, U+2208-2209, U+220B-220C, U+220F-2211, U+2215, U+2218-221A, U+221E, U+2223, U+2225, U+2227-2228, U+222B, U+2237, U+223C, U+2249, U+2261, U+2282-2287, U+2302-2305, U+2318, U+2325, U+2374, U+23FB-23FE, U+2500-25A1, U+25AA-25AB, U+25B2-25C7, U+25CA, U+25CC, U+25CE-25CF, U+25D4-25D5, U+25E7-25EB, U+25EF, U+26A0-26A1, U+2715, U+276E-2771, U+27E8-27E9, U+27F5-27F7, U+2B58, U+E0A0-E0A2, U+E0B0-E0B3, U+FEFF" }] });
const outfitRest = localFont({ src: "./fonts/Outfit-VF.rest.woff2", variable: "--font-outfit-rest", weight: "100 900", style: "normal", display: "swap", preload: false, adjustFontFallback: false, declarations: [{ prop: "unicode-range", value: "U+000D, U+0100-0107, U+010A-0113, U+0116-011B, U+011E-0123, U+0126-0127, U+012A-012B, U+012E-0133, U+0136-0137, U+0139-013E, U+0141-0148, U+014A-014D, U+0150-015B, U+015E-0161, U+0164-0165, U+016A-017E, U+01CD-01CE, U+0218-021B, U+0237, U+02BC, U+02C6-02C7, U+02D8-02DD, U+0300-0304, U+0306-0308, U+030A-030C, U+0312, U+0326-0328, U+1E80-1E85, U+1E9E, U+1EF2-1EF3, U+2044, U+2120, U+2215, U+FB01-FB02" }] });

// what a shared link says; the Lean build says what its own start page and sharing picture say
const lean = isLeanEngine();
const LEAN_LINE = `Trade Solana tokens with leverage, or launch a market for one.${TEST_MONEY}`;
const shareTitle = lean ? "Percolator: trade Solana tokens with leverage" : "Percolator - Permissionless Perps on Solana";
const shareLine = lean ? LEAN_LINE : "Launch and trade perpetual futures for any Solana token.";

export const metadata: Metadata = {
  // SITE_URL: percolator.trade (percolatorlaunch.com 301s to it), on the Lean build the address of its own.
  // metadataBase MUST be the live host so og:image / twitter:image resolve to a
  // direct 200 (X's card renderer won't follow a 301 on the image URL, which
  // left the card image blank).
  metadataBase: new URL(SITE_URL),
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
    url: SITE_URL,
    siteName: "Percolator",
    title: shareTitle,
    description: shareLine,
    type: "website",
    locale: "en_US",
    images: SHARE_IMAGES,
  },
  twitter: {
    card: "summary_large_image",
    site: "@PercolatorTrade",
    title: shareTitle,
    description: shareLine,
    images: SHARE_IMAGES,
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
    <html lang="en" suppressHydrationWarning data-scroll-behavior="smooth" className={`${geist.variable} ${jetbrainsMono.variable} ${outfit.variable} ${geistRest.variable} ${jetbrainsMonoRest.variable} ${outfitRest.variable}`}>
      <head>
        {/* The first script of the page: the reads the page's headers name. A module marked async runs at once; a classic script, as all below, waits for the style sheets, and one that stood before this would hold it back too (earlyScript). */}
        {isLeanEngine() ? <script id="lean-early" type="module" async dangerouslySetInnerHTML={{ __html: earlyScript() }} /> : null}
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
