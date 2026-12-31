import { describe, expect, it } from "vitest";
import { NOTICE_FLOOR, ownerNotices, type OwnerFacts } from "@/lib/engine/addons/views/owner-notices";

const none: OwnerFacts = { positions: [], markets: [], fees: [], buffers: [] };
const pos = (health: OwnerFacts["positions"][number]["health"]) => ({ market: "A", name: "RAY", side: "long" as const, health });
const mkt = (o: Partial<OwnerFacts["markets"][number]>) => ({ market: "B", name: "JUP", ended: false, pool: false, idle: 0n, hasPosition: false, ...o });

describe("owner notices", () => {
  it("says nothing when nothing is wrong or waiting", () => {
    expect(ownerNotices({ ...none, positions: [pos("ok"), pos("unknown"), pos(null)], markets: [mkt({}), mkt({ ended: true })], fees: [{ market: "B", name: "JUP", claimable: NOTICE_FLOOR - 1n }], buffers: [{ market: "B", name: "JUP", ready: false }] })).toEqual([]);
  });
  it("names the position that is close and leads to its market", () => {
    expect(ownerNotices({ ...none, positions: [pos("near")] })).toEqual([{ id: "liq-A", tone: "warn", href: "/trade/A", text: "RAY long is close to liquidation" }]);
    expect(ownerNotices({ ...none, positions: [pos("liquidatable")] })[0]!.text).toBe("RAY long can be liquidated now");
  });
  it("an ended market leads the pool's owner to its page and a trader to the market", () => {
    expect(ownerNotices({ ...none, markets: [mkt({ ended: true, pool: true })] })[0]!.href).toBe("/my-markets/B");
    expect(ownerNotices({ ...none, markets: [mkt({ ended: true, idle: 5_000_000n })] })[0]).toEqual({ id: "end-B", tone: "warn", href: "/trade/B", text: "JUP has ended: take your money out" });
  });
  it("a locked vault and money of their own beside it are two notices, each leading to its own page", () => {
    const lock = { end: 1_800_000_000n }, said = (o: object) => ownerNotices({ ...none, markets: [mkt({ ended: true, pool: true, lock, ...o })] }).map((n) => [n.href, /take your money out/.test(n.text)]);
    expect(said({})).toEqual([["/my-markets/B", false]]);
    for (const o of [{ idle: 5_000_000n }, { hasPosition: true }]) expect(said(o)).toEqual([["/my-markets/B", false], ["/trade/B", true]]);
    const ids = ownerNotices({ ...none, markets: [mkt({ ended: true, pool: true, lock, hasPosition: true })] }).map((n) => n.id); expect(new Set(ids).size).toBe(ids.length);
    expect(said({ lock: undefined, hasPosition: true })).toEqual([["/my-markets/B", true]]); // no lock: all of it is on the vault's page, as before
  });
  it("a creator reads that the date is over, whether they hold a position there or not; before the date, or by a clock that was not read, nothing", () => {
    const end = 1_800_000_000n, said = (o: object) => ownerNotices({ ...none, markets: [mkt({ pool: true, lock: { end, now: end }, ...o })] }).map((n) => [n.id, n.href, n.text]);
    const own = ["free-B", "/my-markets/B", "JUP has closed: your vault is free once nobody has a position there"]; expect(said({})).toEqual([own]); expect(said({ hasPosition: true })).toContainEqual(own);
    for (const o of [{ pool: false }, { lock: undefined }, { lock: { end: null } }, { lock: { end, now: end - 1n } }, { lock: { end, now: null } }]) expect(said(o)).toEqual([]);
  });
  it("money that waits, losses first", () => {
    const got = ownerNotices({ positions: [pos("near")], markets: [mkt({ idle: 1_234_560_000n })], fees: [{ market: "C", name: "WIF", claimable: 2_500_000n }], buffers: [{ market: "D", name: "BONK", ready: true }] });
    expect(got.map((n) => n.text)).toEqual(["RAY long is close to liquidation", "$2.50 of fees to claim in WIF", "Your stake in BONK's insurance fund can be withdrawn", "$1,234.56 waits in JUP"]);
  });
  it("idle money beside an open position is part of the position", () => {
    expect(ownerNotices({ ...none, markets: [mkt({ idle: 5_000_000n, hasPosition: true })] })).toEqual([]);
  });
});
