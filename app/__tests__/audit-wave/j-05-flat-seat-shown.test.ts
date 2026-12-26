// @vitest-environment node
/** aw2-app-journey-1225-05: money that lies in a market keeps the market in its owner's lists, also with no position and after the liquidity went. */
import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { visibleItems, type MarketItem } from "@/lib/engine/addons/views/read";
import { isOffered } from "@/lib/engine/offer";

const me = Keypair.generate().publicKey, item = (o: Partial<MarketItem>) => ({ address: Keypair.generate().publicKey, trading: { stage: "no-liquidity", lpEquity: 0n, lpAuth: null }, position: null, ...o }) as MarketItem;
const seat = { account: { capital: 500_000_000n, positions: [] } } as never;

describe("a market where a wallet has an account without a position", () => {
  it("stays on its owner's page when the liquidity is gone, and when it is not listed", () => {
    for (const o of [{}, { trading: undefined, unlisted: true }]) { expect(visibleItems([item({ ...o, seat })], me)).toHaveLength(1); expect(visibleItems([item({ ...o, seat: null })], me)).toHaveLength(0); }
  });
  it("is offered to them beside the token markets, and to nobody else", () => {
    const a = { tokenMarkets: true, own: false }; expect(isOffered({ position: null, held: undefined, seat }, a)).toBe(true); expect(isOffered({ position: null, held: undefined, seat: null }, a)).toBe(false);
  });
});
