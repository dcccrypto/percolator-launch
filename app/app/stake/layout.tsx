import type { Metadata } from "next";
import type { ReactNode } from "react";
import { TEST_MONEY, pageMetadata } from "@/lib/seo";
import { isLeanEngine } from "@/lib/engine/config";
import { STAKE_PAGE } from "@/lib/stake-page";

export const metadata: Metadata = isLeanEngine() ? pageMetadata({ ...STAKE_PAGE, description: `${STAKE_PAGE.description}${TEST_MONEY}` }) : pageMetadata({
  title: "Staking",
  description:
    "Staking: stake into a market's pool to receive a share of that market's trading fees. The pool admin can move staked funds into the market's insurance fund, where trading losses can use them, so your stake can lose value.",
  path: "/stake",
  keywords: ["staking", "Solana staking", "DeFi pools", "protocol yield"],
});

export default function StakeLayout({ children }: { children: ReactNode }) {
  return children;
}
