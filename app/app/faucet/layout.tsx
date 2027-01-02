import type { Metadata } from "next";
import type { ReactNode } from "react";
import { pageMetadata } from "@/lib/seo";

// page.tsx is a client component ("use client"), which can't export metadata —
// without this layout the route inherited the root layout's generic title.
export const metadata: Metadata = pageMetadata({
  title: "Faucet — Test Funds",
  path: "/faucet",
  description:
    "Get devnet SOL and test USDC to trade on the Percolator playground.",
});

export default function FaucetLayout({ children }: { children: ReactNode }) {
  return children;
}
