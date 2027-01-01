import type { Metadata } from "next";
import type { ReactNode } from "react";
import { TEST_MONEY, pageMetadata } from "@/lib/seo";
import { isLeanEngine } from "@/lib/engine/config";
import { RULES } from "@/lib/feeds/rules";

export const metadata: Metadata = pageMetadata(isLeanEngine() ? {
  title: "Launch a market",
  description: `Launch a market with leverage for a token on Solana Mainnet that has traded for ${RULES.devnet.minAgeHours} hours or more and has at least $${RULES.devnet.minLiquidityUsd.toLocaleString("en-US")} in its pools.${TEST_MONEY}`,
  path: "/create",
} : {
  title: "Launch a Perpetual Market",
  description:
    "Create a permissionless perpetual futures market for any Solana token in minutes. Fully on-chain, transparent, and no permission required.",
  path: "/create",
  keywords: ["launch perp market", "create perpetual", "permissionless markets", "Solana"],
});

export default function CreateLayout({ children }: { children: ReactNode }) {
  return children;
}
