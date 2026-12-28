"use client";

/** Long or Short on the trade page, with the press that was made on the first picture before the page was there */
import { useLayoutEffect } from "react";
import { useChoice } from "@/hooks/lean/useTypedAmount";
import { dropEarlySide, earlySide } from "@/lib/engine/early-paint";

/** `market`: the one on screen, null until it is known. The early press belongs to the first one: it becomes the choice made there, and is no other market's default */
export function useSide(market: string | null): ["long" | "short", (s: "long" | "short") => void] {
  const [side, setSide] = useChoice<"long" | "short">("order", market ?? "", earlySide() ?? "long");
  // at every drawing: the first picture can still stand, and be pressed, when the market is known already. A press on the page itself is the later word
  useLayoutEffect(() => { const early = market ? earlySide() : undefined; if (early) { dropEarlySide(); setSide(early); } });
  return [side, (s) => { dropEarlySide(); setSide(s); }];
}
