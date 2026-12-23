import type { Metadata } from "next";
import { TryRoute } from "./TryRoute";

export const metadata: Metadata = { title: "Try Percolator on devnet" };

export default function TryPage() {
  return <TryRoute />;
}
