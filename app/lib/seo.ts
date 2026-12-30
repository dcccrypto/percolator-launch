import type { Metadata } from "next";
import { getNetwork } from "@/lib/config";
import { isLeanEngine } from "@/lib/engine/config";

/**
 * Shared metadata helpers for per-route SEO.
 *
 * Most pages are `"use client"` components and cannot `export const metadata`.
 * The fix is a sibling server-component `layout.tsx` per route that re-exports
 * `pageMetadata({...})`. `metadataBase` (set in app/layout.tsx) is SITE_URL,
 * so relative canonical paths resolve correctly.
 */

export const SITE_NAME = "Percolator";
/**
 * Where this app is to be found. The Lean app has an address of its own: percolator.trade is the waitlist and sends every page of the app away (middleware.ts), so a link that names it is a dead one.
 * NEXT_PUBLIC_LEAN_SITE_URL: another address of a Lean build (read in full: Next inlines it).
 */
const lean = isLeanEngine();
const LEAN_HOME = getNetwork() === "devnet" ? "https://devnet.percolator.trade" : "https://percolator.trade";
export const leanSite = (set: string | undefined): string => { try { const u = new URL(set?.trim() || LEAN_HOME); return /^https?:$/.test(u.protocol) ? u.origin : LEAN_HOME; } catch { return LEAN_HOME; } };
export const SITE_URL = lean ? leanSite(process.env.NEXT_PUBLIC_LEAN_SITE_URL) : "https://percolator.trade";
/** the end of every description of the Lean app on devnet: whoever sees only the card of a link reads there that no real money is asked for */
export const TEST_MONEY = lean && getNetwork() === "devnet" ? " Solana devnet, test money only." : "";

/**
 * The picture of a shared link, by its full address. Left to Next, a preview deployment (which is what the public name points to) gives the address of the deployment itself, a host nobody knows and that may ask
 * for a login; and a page that has words of its own loses the start page's picture. The older engine keeps what Next makes of the picture's file.
 */
export const SHARE_IMAGES = lean ? [{ url: `${SITE_URL}/opengraph-image`, width: 1200, height: 630, alt: `Percolator: trade Solana tokens with leverage, or launch a market for one.${TEST_MONEY}` }] : undefined;
export const shareImages = SHARE_IMAGES ? { images: SHARE_IMAGES } : {};
export const TWITTER_HANDLE = "@PercolatorTrade";

type PageMetaOpts = {
  /** Bare page title (no brand). The root template appends " | Percolator". */
  title: string;
  description: string;
  /** Absolute path beginning with "/", e.g. "/trade". Used for canonical + og:url. */
  path: string;
  /** Personalized/private pages should not be indexed. */
  noindex?: boolean;
  keywords?: string[];
};

export function pageMetadata({ title, description, path, noindex, keywords }: PageMetaOpts): Metadata {
  const ogTitle = `${title} | ${SITE_NAME}`;
  const url = `${SITE_URL}${path}`;
  return {
    title,
    description,
    ...(keywords ? { keywords } : {}),
    alternates: { canonical: path },
    openGraph: {
      title: ogTitle,
      description,
      url,
      siteName: SITE_NAME,
      type: "website",
      locale: "en_US",
      ...shareImages,
    },
    twitter: {
      card: "summary_large_image",
      site: TWITTER_HANDLE,
      title: ogTitle,
      description,
      ...shareImages,
    },
    robots: noindex
      ? { index: false, follow: false, googleBot: { index: false, follow: false } }
      : { index: true, follow: true, googleBot: { index: true, follow: true } },
  };
}

/** Minimal passthrough layout body — routes render children unchanged. */
export type SeoLayoutProps = { children: React.ReactNode };
