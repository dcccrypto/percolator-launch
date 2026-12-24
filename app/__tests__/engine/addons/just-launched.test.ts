// @vitest-environment node
/** a market this page just created is in the list at once, for its creator only, until a read has it */
import { describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { justLaunched, missingLaunched, noteLaunched, onLaunched, withOwnNew } from "@/lib/engine/addons/launcher/just-launched";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import { marketName, visibleItems } from "@/lib/engine/addons/views/read";

const k = () => Keypair.generate().publicKey, creator = k();
const launched = () => ({ market: k(), record: k(), creator, label: "BTC", asset: "BTC", initPrice: 100_000_000n, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n } });

describe("a market launched on this page", () => {
  it("is announced at once, as a market that is still being set up", () => {
    const seen = vi.fn(), off = onLaunched(seen), a = launched();
    noteLaunched(a); off();
    const it = justLaunched().find((x) => x.address.equals(a.market))!;
    expect(seen).toHaveBeenCalledTimes(1);
    expect(marketGroup(it)).toBe("pending"); expect(marketName(it, [it])).toBe("BTC-PERP"); expect(visibleItems([it], creator)).toHaveLength(1);
  });
  it("is added for its creator only, and only while the read does not have it and does not call it closed", () => {
    const a = launched(); noteLaunched(a);
    const mine = justLaunched().filter((x) => x.address.equals(a.market));
    expect(missingLaunched([], mine, creator)).toHaveLength(1);
    expect(missingLaunched([], mine, k())).toHaveLength(0);
    expect(missingLaunched([], mine, null)).toHaveLength(0);
    expect(missingLaunched(mine, mine, creator)).toHaveLength(0);
    expect(missingLaunched([], mine, creator, [a.market])).toHaveLength(0);
  });
  it("stands in front of the first tab of the Markets page, for its creator only", () => {
    const a = launched(), b = launched(); noteLaunched(b); noteLaunched(a);
    const of = (m: typeof a) => justLaunched().filter((x) => x.address.equals(m.market)), [A] = of(a), [B] = of(b);
    expect(withOwnNew([B, A], [B], [A], creator)).toEqual([A, B]); // hidden from the tab while it is being set up
    expect(withOwnNew([B, A], [B, A], [A], creator)).toEqual([A, B]); // never twice
    expect(withOwnNew([B, A], [B], [A], k())).toEqual([B]);
    expect(withOwnNew([B, A], [B], [A], null)).toEqual([B]);
  });
  it("is dropped after five minutes, and a second note replaces the first", () => {
    const a = launched(), t = Date.now(); noteLaunched(a, t); noteLaunched(a, t);
    expect(justLaunched().filter((x) => x.address.equals(a.market))).toHaveLength(1);
    noteLaunched(launched(), t + 301_000);
    expect(justLaunched().some((x) => x.address.equals(a.market))).toBe(false);
  });
});
