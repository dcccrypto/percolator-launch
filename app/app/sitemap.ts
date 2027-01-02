import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/seo";
import { isLeanEngine } from "@/lib/engine/config";
import { leanMarketsResponse } from "@/lib/engine/lean-markets-api";

const BASE_URL = SITE_URL;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const staticRoutes: MetadataRoute.Sitemap = [
    { url: BASE_URL, changeFrequency: "daily", priority: 1.0 },
    { url: `${BASE_URL}/markets`, changeFrequency: "hourly", priority: 0.9 },
    { url: `${BASE_URL}/create`, changeFrequency: "weekly", priority: 0.7 },
    { url: `${BASE_URL}/leaderboard`, changeFrequency: "hourly", priority: 0.6 },
    { url: `${BASE_URL}/developers`, changeFrequency: "weekly", priority: 0.5 },
  ];

  // Per-market /trade/[slab] routes
  let marketRoutes: MetadataRoute.Sitemap = [];
  try {
    let markets: Array<{ slab_address?: string; market?: string; address?: string }> = [];
    if (isLeanEngine()) markets = ((await leanMarketsResponse()).body as { markets: typeof markets }).markets;
    else {
      const res = await fetch(`${BASE_URL}/api/markets`, { next: { revalidate: 3600 } });
      if (res.ok) { const data = await res.json(); markets = data?.markets ?? data ?? []; }
    }
    marketRoutes = markets.map((m) => m.slab_address ?? m.market ?? m.address).filter((a): a is string => !!a).map((a) => ({ url: `${BASE_URL}/trade/${a}`, changeFrequency: "hourly" as const, priority: 0.7 }));
  } catch {
    // Non-fatal — sitemap works without dynamic markets
  }

  return [...staticRoutes, ...marketRoutes];
}
