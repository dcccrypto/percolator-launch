"use client";

/** The trade page while its live reads are refused and only the last known list is there: the price as it was read, how old that is, and no ticket (nothing is sized or signed from it). No state, no funding and no open interest: from an old reading they would say what nobody knows now. */
import type { FC } from "react";
import { ButtonLink } from "../../kit";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { priceText } from "../../kit/figures";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { tokenUsd, tokensPer } from "@/lib/engine/per-token";
import { MarketImg, MarketName } from "../TokenImg";
import { LookNote } from "../ui";

export const LookMarket: FC<{ it: MarketItem; name: string; m: Parameters<typeof LookNote>[0]["m"]; /** a wallet is connected: it may hold something here */ wallet?: boolean }> = ({ it, name, m, wallet }) => (
  <div data-testid="lean-look-market" data-market={it.address.toBase58()} className="flex max-w-[560px] flex-col gap-3">
    <div className="flex items-center gap-3">
      <MarketImg it={it} size={24} />
      <h2 className="min-w-0 flex-1 truncate text-market font-semibold"><MarketName name={name} /></h2>
      <span className="shrink-0 text-right"><span className="block text-label text-soft">Last known price</span><span data-testid="lean-look-price" className="fig text-lead text-soft">{priceText(tokenUsd(it.markPrice, tokensPer(it)))}</span></span>
    </div>
    {/* this view is never the live one: its age is always said */}
    <div className="-mx-4 border-y border-line"><LookNote m={{ ...m, failing: true }} /></div>
    <p data-testid="lean-look-no-orders">The live figures of this market are not here yet, so nothing can be opened or closed. This page keeps trying.</p>
    {wallet && marketGroup(it) !== "ended" /* there nothing moves any more */ ? <p data-testid="lean-look-held" className="text-soft">A position you have here goes on meanwhile: it can win, lose and be liquidated.</p> : null}
    <div><ButtonLink href="/markets">All markets</ButtonLink></div>
  </div>
);
