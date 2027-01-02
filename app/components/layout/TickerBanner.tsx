"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { type Network, getConfig } from "@/lib/config";
import { MAX_LEVERAGE_X } from "@/lib/market-params";
import { isLeanEngine } from "@/lib/engine/config";

// Routes where the marketing marquee is suppressed: the trading "workstation"
// pages, where a scrolling slogan strip reads as unserious and eats vertical
// space. It stays on landing / browse pages, where the devnet branding fits.
const WORKSTATION_ROUTES = [
  "/trade",
  "/analytics",
  "/portfolio",
  "/my-markets",
  "/stake",
  "/earn",
  "/create",
  "/dashboard",
];

const DEVNET_ITEMS = [
  "not real money.",
  "break things. report bugs.",
  "mainnet soon™",
  "don't trust, verify.",
  "devnet — not real money.",
  "permissionless perpetuals.",
  "fully on-chain.",
  "no governance. no gatekeepers.",
  "insurance fund on every market.",
];

const MAINNET_ITEMS = [
  "permissionless perpetuals.",
  "fully on-chain.",
  "no governance. no gatekeepers.",
  "insurance fund on every market.",
  `up to ${MAX_LEVERAGE_X}x leverage.`,
  "any SPL token.",
  "don't trust, verify.",
  "trade anything. permissionlessly.",
];

function TickerContent({ items, colorClass, dotClass }: { items: string[]; colorClass: string; dotClass: string }) {
  return (
    <>
      {items.map((text, i) => (
        <span
          key={i}
          className={`shrink-0 px-8 text-[10px] font-medium uppercase tracking-[0.15em] ${colorClass}`}
        >
          {text}
          <span className={`ml-8 ${dotClass}`}>·</span>
        </span>
      ))}
    </>
  );
}

export function TickerBanner() {
  // the build's own network from the first (server) render, so a devnet page never paints the mainnet strip; the effect adds a local override
  const [network, setNetwork] = useState<Network>(process.env.NEXT_PUBLIC_DEFAULT_NETWORK?.trim() === "devnet" ? "devnet" : "mainnet");
  useEffect(() => { setNetwork(getConfig().network); }, []);

  const pathname = usePathname();
  // No moving strip on the Lean build (owner, 26 Dec)
  if (isLeanEngine()) return null;
  if (pathname && WORKSTATION_ROUTES.some((r) => pathname === r || pathname.startsWith(r + "/"))) {
    return null;
  }

  const isMainnet = network === "mainnet";
  const items = isMainnet ? MAINNET_ITEMS : DEVNET_ITEMS;
  const borderClass = isMainnet ? "border-[var(--accent)]/15" : "border-[var(--warning)]/15";
  const bgClass = isMainnet ? "bg-[var(--accent)]/[0.03]" : "bg-[var(--warning)]/[0.03]";
  const colorClass = isMainnet ? "text-[var(--accent)]/70" : "text-[var(--warning)]";
  const dotClass = isMainnet ? "text-[var(--accent)]/20" : "text-[var(--warning)]/20";

  return (
    <div className={`ticker-banner relative z-40 overflow-hidden border-b ${borderClass} ${bgClass}`}>
      <div className="ticker-track inline-flex">
        <TickerContent items={items} colorClass={colorClass} dotClass={dotClass} />
        <TickerContent items={items} colorClass={colorClass} dotClass={dotClass} />
      </div>
    </div>
  );
}
