"use client";

import { notFound } from "next/navigation";
import { LeanCreatorMarket } from "@/components/lean/app/pages";
import { isLeanEngine } from "@/lib/engine/config";

/** one market for its creator: Lean engine only */
export default function Route() {
  if (!isLeanEngine()) notFound();
  return <LeanCreatorMarket />;
}
