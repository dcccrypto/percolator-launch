"use client";

import { notFound } from "next/navigation";
import { LeanEndMarket } from "@/components/lean/app/pages";
import { isLeanEngine } from "@/lib/engine/config";

export default function Route() {
  return isLeanEngine() ? <LeanEndMarket /> : notFound();
}
