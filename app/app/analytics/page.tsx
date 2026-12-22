"use client";

import { notFound } from "next/navigation";
import { isLeanEngine } from "@/lib/engine/config";
import { LeanAnalytics } from "@/components/lean/app/pages";

/** /analytics: the all-markets overview exists on the Lean build only; other builds have no such route (they show not-found, as before). */
export default function AnalyticsOverviewPage() {
  if (!isLeanEngine()) notFound();
  return <LeanAnalytics />;
}
