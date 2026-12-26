import type { Metadata } from "next";
import { Suspense, type ReactNode } from "react";
import { SITE_NAME, SITE_URL, TWITTER_HANDLE } from "@/lib/seo";
import { fetchMarketMeta, formatUsd } from "@/lib/market-meta";
import { JsonLd } from "@/components/seo/JsonLd";
import { marketSchema, breadcrumbSchema } from "@/lib/structured-data";
import { isLeanEngine } from "@/lib/engine/config";

/** the Lean app names a market by its token's ticker alone */
const perp = () => (isLeanEngine() ? "" : "-PERP");

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slab: string }>;
}): Promise<Metadata> {
  const { slab } = await params;
  const market = await fetchMarketMeta(slab);

  // Canonical always points to the resolved address form (slug + address render
  // the same page — collapse them onto one canonical URL).
  const canonicalSlab = market?.slabAddress ?? slab;
  const path = `/trade/${canonicalSlab}`;
  const url = `${SITE_URL}${path}`;

  const sym = market?.symbol || "";
  const title = sym ? `${sym}${perp()} Perpetual Futures` : "Perpetual Futures Market";
  const priceStr = market?.price ? ` Mark price ${formatUsd(market.price)}.` : "";
  const description = sym
    ? `Trade ${sym} perpetual futures on Percolator — on-chain, permissionless, and self-custodial.${priceStr} Live funding, deep liquidity, no signup, on Solana.`
    : "Trade on-chain perpetual futures on Percolator — permissionless and self-custodial, on Solana.";
  const ogTitle = `${title} | ${SITE_NAME}`;

  return {
    title,
    description,
    alternates: { canonical: path },
    openGraph: {
      title: ogTitle,
      description,
      url,
      siteName: SITE_NAME,
      type: "website",
      locale: "en_US",
    },
    twitter: {
      card: "summary_large_image",
      site: TWITTER_HANDLE,
      title: ogTitle,
      description,
    },
    robots: { index: true, follow: true, googleBot: { index: true, follow: true } },
  };
}

/**
 * JSON-LD block, isolated behind Suspense so its fetchMarketMeta await (an
 * HTTP self-fetch to /api/markets/[slab] — data-cached 300s, but a real
 * network round-trip when cold) does NOT hold up streaming the client page
 * shell. When the layout body itself awaited this fetch, every navigation
 * held the entire RSC response behind it, pinning the route's loading.tsx
 * skeleton on screen for the duration — structured data for crawlers isn't
 * worth a visible skeleton for users. Crawlers still get the full JSON-LD:
 * the stream completes before the document is read.
 */
async function TradeJsonLd({ slab }: { slab: string }) {
  const market = await fetchMarketMeta(slab); // cached (revalidate 300) — shared with generateMetadata
  const canonicalSlab = market?.slabAddress ?? slab;
  const sym = market?.symbol || "";
  const path = `/trade/${canonicalSlab}`;
  return (
    <JsonLd
      data={[
        marketSchema({ symbol: sym, path }),
        breadcrumbSchema([
          { name: "Markets", path: "/markets" },
          { name: sym ? `${sym}${perp()}` : "Market", path },
        ]),
      ]}
    />
  );
}

/** no path is built ahead; each one is rendered on its first visit and then served from the cache (the page reads its market in the browser) */
export function generateStaticParams(): { slab: string }[] { return []; }
export const revalidate = 300;

export default async function TradeSlabLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ slab: string }>;
}) {
  const { slab } = await params;

  return (
    <>
      <Suspense fallback={null}>
        <TradeJsonLd slab={slab} />
      </Suspense>
      {children}
    </>
  );
}
