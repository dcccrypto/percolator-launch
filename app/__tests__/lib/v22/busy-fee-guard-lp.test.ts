// @vitest-environment node
/**
 * Council F7 F3/F4 for lib/v22/fresh-busy-fee.ts.
 * F4: a growth record that is PRESENT but whose LP cannot be resolved is UNKNOWN (null, fail closed), never "absent" (undefined / 0n).
 * F3: guard-dependence of busyFeeBpsFromBytes. NOT constructible from the existing fixtures: see the last describe (the guard only
 *     changes the quote's leverage / closed flag, the utilisation fee is computed from the fill, so guardInfo never moves the bps).
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PublicKey } from "@solana/web3.js";
import { pinV22, modeFixtures } from "../../helpers/v22-fixtures";
import * as C from "@/lib/limits/constants";
import { marketOffsets } from "@/lib/v22/market-offsets";
import { ASSET_GROWTH_FIELD_OFF } from "@/lib/v22/sdk/records/growth-v19";
import { __setRc23OpenLimitsForTest, growthRecordPresence } from "@/lib/v21/growth-market";

const LP_PK = new PublicKey(new Uint8Array(32).fill(61));
const resolveLpAccounts = vi.fn(async (..._a: unknown[]): Promise<{ lpPortfolio: PublicKey } | null> => null);
vi.mock("@/lib/limits/lp-discovery", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  resolveLpAccounts: (...a: unknown[]) => resolveLpAccounts(...a),
}));

import { BUSY_LP_KEY_TTL_MS, __resetBusyLpKeyCacheForTest, busyFeeBpsFromBytes, busyFeeLpPortfolio, readFreshBusyFeeBps } from "@/lib/v22/fresh-busy-fee";
import { readTradeSnapshot } from "@/lib/v22/trade-snapshot";

pinV22();

const FX = join(__dirname, "..", "..", "fixtures", "v22-growth");
const load = (f: string) => new Uint8Array(Buffer.from((JSON.parse(readFileSync(join(FX, f), "utf8")) as { data: string }).data, "base64"));
const GROWTH_MARKET = load("chillhouse-t.market.json");
const GROWTH_LP = load("chillhouse-t.lp.json");
const NO_GROWTH_MARKET = modeFixtures().market;

const prog = new PublicKey(new Uint8Array(32).fill(5));
const mkt = new PublicKey(new Uint8Array(32).fill(6));
const G = { direction: "long" as const, takerEffQ: 0n, sizeQ: 1_000n };
const info = (d: Uint8Array) => ({ data: Buffer.from(d) });
function chain(market: Uint8Array) {
  return {
    getAccountInfo: vi.fn(async () => info(market)),
    getMultipleAccountsInfo: vi.fn(async (keys: PublicKey[]) => keys.map(() => info(GROWTH_LP))),
    getSlot: vi.fn(async () => 512_137_100),
  };
}

describe("F4: growth record present, LP unresolvable -> unknown, not absent", () => {
  it("fixtures: record present / absent", () => {
    expect(growthRecordPresence(GROWTH_MARKET)).toBe("present");
    expect(growthRecordPresence(NO_GROWTH_MARKET)).toBe("absent");
  });
  it("busyFeeLpPortfolio: present + resolveLpAccounts null -> null (not undefined)", async () => {
    resolveLpAccounts.mockClear();
    resolveLpAccounts.mockResolvedValueOnce(null);
    const r = await busyFeeLpPortfolio(chain(GROWTH_MARKET) as never, prog, mkt, GROWTH_MARKET);
    expect(resolveLpAccounts).toHaveBeenCalledTimes(1);
    expect(r).toBeNull();
    expect(r).not.toBeUndefined();
  });
  it("busyFeeLpPortfolio: absent record -> undefined and no LP lookup; resolved LP -> its portfolio", async () => {
    resolveLpAccounts.mockClear();
    expect(await busyFeeLpPortfolio(chain(NO_GROWTH_MARKET) as never, prog, mkt, NO_GROWTH_MARKET)).toBeUndefined();
    expect(resolveLpAccounts).not.toHaveBeenCalled();
    resolveLpAccounts.mockResolvedValueOnce({ lpPortfolio: LP_PK });
    expect((await busyFeeLpPortfolio(chain(GROWTH_MARKET) as never, prog, mkt, GROWTH_MARKET))!.equals(LP_PK)).toBe(true);
  });
  it("readFreshBusyFeeBps: present + LP unresolvable -> null (fail closed), not 0n", async () => {
    resolveLpAccounts.mockResolvedValueOnce(null);
    const r = await readFreshBusyFeeBps(chain(GROWTH_MARKET) as never, prog, mkt, G);
    expect(r).toBeNull();
    expect(r).not.toBe(0n);
  });
  it("readFreshBusyFeeBps: absent record -> 0n (the known no-fee answer is unchanged)", async () => {
    expect(await readFreshBusyFeeBps(chain(NO_GROWTH_MARKET) as never, prog, mkt, G)).toBe(0n);
  });
});

describe("F3: leverage guard vs busy-side bps", () => {
  /** Chillhouse market with the vault LP bound to LP_PK, kink 0 and a 20% fee ceiling: a real, non-zero busy-side fee (1 bps at this size). */
  function feeMarket(guardBit: boolean): Uint8Array {
    const M = GROWTH_MARKET.slice();
    const O = marketOffsets(M);
    const off = O.wrapperOff(0) + O.layout.wrapperSlot.growth;
    const dv = new DataView(M.buffer);
    dv.setUint16(off + ASSET_GROWTH_FIELD_OFF.utilFeeMaxBps, 2000, true);
    dv.setUint16(off + ASSET_GROWTH_FIELD_OFF.kinkBps, 0, true);
    if (guardBit) M[off + ASSET_GROWTH_FIELD_OFF.flags] |= 0x04; // GROWTH_FLAG_LEV_GUARD_V22: a guard is required
    const b = O.wrapperOff(0) + C.ASSET_VAULT_LP_OFF;
    M[b + C.AV_FLAGS] = C.ASSET_VAULT_LP_FLAG_BOUND;
    M.fill(61, b + C.AV_VAULT_LP_PORTFOLIO, b + C.AV_VAULT_LP_PORTFOLIO + 32);
    return M;
  }
  const bps = (raw: Uint8Array, guardInfo: { data: Uint8Array; owner: PublicKey } | null | undefined) =>
    busyFeeBpsFromBytes({ programId: prog, market: mkt, raw, lpPk: LP_PK, lpInfo: info(GROWTH_LP), guardInfo: guardInfo as never, slot: 512_137_100n, g: G });

  it("NOT CONSTRUCTIBLE: a required-but-missing guard closes the quote yet leaves the busy-side bps unchanged (pins that, with a non-zero base rate)", () => {
    __setRc23OpenLimitsForTest(true);
    try {
      for (const guardBit of [false, true]) {
        const raw = feeMarket(guardBit);
        const notRead = bps(raw, undefined);
        expect(notRead).toBe(1n); // the base rate is real, so "== 0n" cannot hide a mutant
        expect(bps(raw, null)).toBe(notRead);
        expect(bps(raw, { data: new Uint8Array(4456), owner: prog })).toBe(notRead); // undecodable for this market == absent
      }
    } finally {
      __setRc23OpenLimitsForTest(null);
    }
  });
});

describe("F6 (council job910-4034 r3): the busy-fee LP key is cached per market, so the click path makes ONE chain read", () => {
  const t0 = 1_000_000;
  function bound(lp: number): Uint8Array {
    const M = GROWTH_MARKET.slice();
    const O = marketOffsets(M);
    const b = O.wrapperOff(0) + C.ASSET_VAULT_LP_OFF;
    M[b + C.AV_FLAGS] = C.ASSET_VAULT_LP_FLAG_BOUND;
    M.fill(lp, b + C.AV_VAULT_LP_PORTFOLIO, b + C.AV_VAULT_LP_PORTFOLIO + 32);
    return M;
  }
  it("prefetch (refresh) resolves + stores; a click within 60 s resolves with NO lookup; after 60 s or a changed binding it looks up again; refresh always looks up", async () => {
    __resetBusyLpKeyCacheForTest();
    resolveLpAccounts.mockReset();
    resolveLpAccounts.mockResolvedValue({ lpPortfolio: LP_PK });
    const raw = bound(61); // the live slab binds the vault LP the lookup resolves
    const c = chain(raw);
    expect((await busyFeeLpPortfolio(c as never, prog, mkt, raw, 0, { refresh: true, now: t0 }))!.equals(LP_PK)).toBe(true);
    expect(resolveLpAccounts).toHaveBeenCalledTimes(1);
    // warm: no lookup, no chain read
    resolveLpAccounts.mockClear();
    expect((await busyFeeLpPortfolio(c as never, prog, mkt, raw, 0, { now: t0 + BUSY_LP_KEY_TTL_MS }))!.equals(LP_PK)).toBe(true);
    expect(resolveLpAccounts).not.toHaveBeenCalled();
    expect(c.getAccountInfo).not.toHaveBeenCalled();
    expect(c.getMultipleAccountsInfo).not.toHaveBeenCalled();
    // expired
    await busyFeeLpPortfolio(c as never, prog, mkt, raw, 0, { now: t0 + BUSY_LP_KEY_TTL_MS + 1 });
    expect(resolveLpAccounts).toHaveBeenCalledTimes(1);
    // refresh bypasses a warm entry
    resolveLpAccounts.mockClear();
    await busyFeeLpPortfolio(c as never, prog, mkt, raw, 0, { refresh: true, now: t0 + BUSY_LP_KEY_TTL_MS + 2 });
    expect(resolveLpAccounts).toHaveBeenCalledTimes(1);
    // the live slab now binds a DIFFERENT vault LP: the cached key is not used
    resolveLpAccounts.mockClear();
    const other = new PublicKey(new Uint8Array(32).fill(62));
    resolveLpAccounts.mockResolvedValue({ lpPortfolio: other });
    expect((await busyFeeLpPortfolio(c as never, prog, mkt, bound(62), 0, { now: t0 + BUSY_LP_KEY_TTL_MS + 3 }))!.equals(other)).toBe(true);
    expect(resolveLpAccounts).toHaveBeenCalledTimes(1);
  });

  it("bound -> unbound within the TTL is a cache miss (no stale vault-LP key); unbound -> unbound still hits", async () => {
    __resetBusyLpKeyCacheForTest();
    resolveLpAccounts.mockReset();
    resolveLpAccounts.mockResolvedValue({ lpPortfolio: LP_PK });
    const rawBound = bound(61);
    const c = chain(rawBound);
    await busyFeeLpPortfolio(c as never, prog, mkt, rawBound, 0, { refresh: true, now: t0 });
    resolveLpAccounts.mockClear();
    const other = new PublicKey(new Uint8Array(32).fill(66));
    resolveLpAccounts.mockResolvedValue({ lpPortfolio: other });
    const rawUnbound = bound(61); // vault LP no longer bound: clear the flag
    rawUnbound[marketOffsets(rawUnbound).wrapperOff(0) + C.ASSET_VAULT_LP_OFF + C.AV_FLAGS] = 0;
    expect((await busyFeeLpPortfolio(c as never, prog, mkt, rawUnbound, 0, { now: t0 + 1 }))!.equals(other)).toBe(true);
    expect(resolveLpAccounts).toHaveBeenCalledTimes(1);
    // the entry re-resolved as unbound: a second unbound click within the TTL hits
    resolveLpAccounts.mockClear();
    expect((await busyFeeLpPortfolio(c as never, prog, mkt, rawUnbound, 0, { now: t0 + 2 }))!.equals(other)).toBe(true);
    expect(resolveLpAccounts).not.toHaveBeenCalled();
    // and unbound -> bound misses again
    await busyFeeLpPortfolio(c as never, prog, mkt, rawBound, 0, { now: t0 + 3 });
    expect(resolveLpAccounts).toHaveBeenCalledTimes(1);
  });

  it("click path with a warm cache: exactly ONE chain read (the snapshot's batched read) before the wallet, and it carries the busy LP key", async () => {
    __resetBusyLpKeyCacheForTest();
    resolveLpAccounts.mockReset();
    resolveLpAccounts.mockResolvedValue({ lpPortfolio: LP_PK });
    const raw = bound(61); // the live slab binds the vault LP the lookup resolves
    const reads = {
      getAccountInfo: vi.fn(async () => info(raw)),
      getMultipleAccountsInfo: vi.fn(async () => [] as never[]),
      getMultipleAccountsInfoAndContext: vi.fn(async (keys: PublicKey[]) => ({ context: { slot: 9 }, value: keys.map(() => info(raw) as never) })),
    };
    await busyFeeLpPortfolio(reads as never, prog, mkt, raw, 0, { refresh: true }); // the confirm-screen prefetch
    for (const f of Object.values(reads)) f.mockClear();
    // the click
    const busyLp = await busyFeeLpPortfolio(reads as never, prog, mkt, raw);
    expect(busyLp).toBeInstanceOf(PublicKey);
    const lp = new PublicKey(new Uint8Array(32).fill(63));
    await readTradeSnapshot(reads as never, { programId: prog, market: mkt, taker: new PublicKey(new Uint8Array(32).fill(64)), lp, matcherCtx: new PublicKey(new Uint8Array(32).fill(65)), busyLp: busyLp as PublicKey }, { withGuard: true });
    expect(reads.getMultipleAccountsInfoAndContext).toHaveBeenCalledTimes(1);
    expect(reads.getAccountInfo).not.toHaveBeenCalled();
    expect(reads.getMultipleAccountsInfo).not.toHaveBeenCalled();
    expect(resolveLpAccounts).toHaveBeenCalledTimes(1); // only the prefetch's lookup
    const [list] = reads.getMultipleAccountsInfoAndContext.mock.calls[0] as unknown as [PublicKey[]];
    expect(list.some((k) => k.equals(LP_PK))).toBe(true);
  });
});
