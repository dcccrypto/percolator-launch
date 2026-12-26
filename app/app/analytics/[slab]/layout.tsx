import type { Metadata } from "next";
import type { ReactNode } from "react";
import { pageMetadata } from "@/lib/seo";

// page.tsx is a client component ("use client"), which can't export metadata —
// without this layout the route inherited the root layout's generic title.
// No per-market fetchMarketMeta here (only the address from the URL): navigation to analytics never
// blocks on a metadata fetch — the same loading.tsx-skeleton trap the trade route's layout had.
export async function generateMetadata({ params }: { params: Promise<{ slab: string }> }): Promise<Metadata> {
  return pageMetadata({
    title: "Market Analytics",
    description:
      "Deep market analytics — engine health, crank status, open interest, insurance fund, and liquidations for a Percolator market.",
    path: `/analytics/${encodeURIComponent((await params).slab)}`,
  });
}

export default function AnalyticsSlabLayout({ children }: { children: ReactNode }) {
  return children;
}
