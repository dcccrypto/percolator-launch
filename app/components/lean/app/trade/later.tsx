"use client";

/** Parts of the trade page that nobody sees at first: the rules and limits of a market stand behind a press. Their code (and that of the insurance fund and the limits, which they show) comes when they are looked at. */
import dynamic from "next/dynamic";

export const MarketInfo = dynamic(() => import("./MarketInfo").then((m) => m.MarketInfo), { ssr: false, loading: () => <div role="status" aria-label="Loading the rules of this market" className="min-h-[320px]" /> });
