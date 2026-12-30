import type { Metadata } from "next";
import type { ReactNode } from "react";
import { TEST_MONEY, pageMetadata } from "@/lib/seo";
import { isLeanEngine } from "@/lib/engine/config";

export const metadata: Metadata = pageMetadata(isLeanEngine() ? {
  title: "Markets",
  description: `Every market on Percolator: Solana tokens to trade long or short with leverage. Anybody can launch one.${TEST_MONEY}`,
  path: "/markets",
} : {
  title: "All Perpetual Markets",
  description:
    "Browse every permissionless perp market on Percolator. Live prices, funding rates, open interest, and 24h volume for Solana token perpetuals.",
  path: "/markets",
  keywords: ["perp markets", "Solana perpetuals", "funding rates", "open interest"],
});

export default function MarketsLayout({ children }: { children: ReactNode }) {
  return children;
}
