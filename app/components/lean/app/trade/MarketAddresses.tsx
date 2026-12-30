"use client";

/** The token and the market by their addresses, once, with the ways to look at both. */
import type { FC } from "react";
import Link from "next/link";
import { flagWords } from "@/lib/feeds/client";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { MintChip } from "../../addons/TokenPicker";
import { AddressLine, ring } from "../../kit";

const link = `rounded-[3px] underline hover:text-ink ${ring}`;
export const MarketAddresses: FC<{ it: MarketItem }> = ({ it }) => (
  <div className="mt-3 flex flex-col gap-2 border-t border-line pt-3 text-label text-soft">
    {it.mint ? <div data-testid="lean-token-line" className="flex flex-wrap items-center gap-2">Token <MintChip mint={it.mint} />{it.flags?.length ? <span>{flagWords(it.flags).join(", ")}</span> : null}</div> : null}
    <AddressLine address={it.address.toBase58()} />
    <p className="flex gap-4"><Link className={link} href={`/analytics/${it.address.toBase58()}`}>Analytics</Link><Link className={link} href="/earn/risk">All risks</Link></p>
  </div>
);
