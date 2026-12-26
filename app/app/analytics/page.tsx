import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { pageMetadata } from "@/lib/seo";
import { isLeanEngine } from "@/lib/engine/config";
import { LeanAnalytics } from "@/components/lean/app/pages";

export const metadata: Metadata = pageMetadata({
  title: "Analytics",
  description: "Volume, open interest and activity across Percolator markets.",
  path: "/analytics",
});

/** /analytics: the all-markets overview exists on the Lean build only; other builds have no such route (they show not-found, as before).
 * Server component, so a non-Lean build answers with a real 404. */
export default function AnalyticsOverviewPage() {
  if (!isLeanEngine()) notFound();
  return <LeanAnalytics />;
}
