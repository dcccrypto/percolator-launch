import type { Metadata } from "next";
import type { ReactNode } from "react";
import { TEST_MONEY, pageMetadata } from "@/lib/seo";
import { isLeanEngine } from "@/lib/engine/config";
import { STAKE_PAGE } from "@/lib/stake-page";

export const metadata: Metadata = isLeanEngine() ? pageMetadata({ ...STAKE_PAGE, description: `${STAKE_PAGE.description}${TEST_MONEY}` }) : pageMetadata({
  title: "Earn Yield as a Liquidity Provider",
  description:
    "Provide liquidity to Percolator perp markets and earn trading fees and funding. Transparent, on-chain LP vaults for Solana perpetuals.",
  path: "/earn",
  keywords: ["DeFi yield", "liquidity provider", "LP vault", "Solana yield"],
});

export default function EarnLayout({ children }: { children: ReactNode }) {
  return children;
}
