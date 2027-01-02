import type { Metadata } from "next";
import type { ReactNode } from "react";
import { TEST_MONEY, pageMetadata } from "@/lib/seo";
import { isLeanEngine } from "@/lib/engine/config";

export const metadata: Metadata = pageMetadata(isLeanEngine() ? {
  title: "Trade",
  description: `Trade Solana tokens long or short with leverage. Prices come from each token's own pools.${TEST_MONEY}`,
  path: "/trade",
} : {
  title: "Trade Perpetual Futures on Solana",
  description:
    "Trade on-chain perpetual futures for any Solana token. Transparent funding rates, and self-custodial positions — no signup required.",
  path: "/trade",
  keywords: ["Solana perps", "perpetual futures", "on-chain trading", "DeFi perps"],
});

export default function TradeLayout({ children }: { children: ReactNode }) {
  return children;
}
