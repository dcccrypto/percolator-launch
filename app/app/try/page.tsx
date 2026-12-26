import type { Metadata } from "next";
import { pageMetadata } from "@/lib/seo";
import { TryRoute } from "./TryRoute";

export const metadata: Metadata = pageMetadata({
  title: "Try Percolator on devnet",
  description: "Set your wallet to devnet, get test funds and make a first trade in five minutes.",
  path: "/try",
});

export default function TryPage() {
  return <TryRoute />;
}
