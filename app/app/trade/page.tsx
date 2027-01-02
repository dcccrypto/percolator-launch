"use client";

import dynamic from "next/dynamic";
import { LeanTrade } from "@/components/lean/app/pages";
import { isLeanEngine } from "@/lib/engine/config";

/** the page of the rust engine, in a chunk of its own: a Lean build never downloads it */
const TradeRedirectPage = dynamic(() => import("./RustPage"));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export default function Route(props: any) {
  return isLeanEngine() ? <LeanTrade /> : <TradeRedirectPage {...props} />;
}
