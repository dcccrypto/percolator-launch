import { notFound } from "next/navigation";
import { getEngineKind } from "@/lib/engine/config";
import { LeanJourney } from "@/components/lean/LeanJourney";

export const metadata = { title: "Percolator on Lean (devnet)", robots: { index: false, follow: false } };

/** /lean exists only on a build with NEXT_PUBLIC_PERCOLATOR_ENGINE=lean; on the rust (default) build it is a 404. */
export default function LeanPage() {
  if (getEngineKind() !== "lean") notFound();
  return <main><LeanJourney /></main>;
}
