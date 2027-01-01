import type { Metadata } from "next";
import type { ReactNode } from "react";
import { TEST_MONEY, pageMetadata } from "@/lib/seo";
import { isLeanEngine } from "@/lib/engine/config";
import { RULES } from "@/lib/feeds/rules";
import { QUALIFYING_PATH } from "@/lib/engine/snapshot";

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
  // the trending list is asked for as soon as the HTML is read: the <head> script that takes it runs only after the style sheets (lib/engine/snapshot.ts)
  return isLeanEngine() ? <><link rel="preload" as="fetch" href={QUALIFYING_PATH} crossOrigin="anonymous" />{children}</> : children;
}
