import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import { TryRoute } from "./TryRoute";

export const metadata: Metadata = pageMetadata({ title: "Try Percolator on devnet", description: "Trade Solana tokens with leverage and test money, step by step.", path: "/try" });

export default function TryPage() {
  return <TryRoute />;
}
