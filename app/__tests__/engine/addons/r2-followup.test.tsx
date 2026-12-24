// @vitest-environment happy-dom
/** Review follow-ups (percolator-launch #4048 notes): V1 price limit + shown quote, V3 cfg owner, V7 20-account refusal, F-A quote decimals. No validator. */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { companions, MAGIC, MARKET_SIZE } from "@percolator/lean";

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }), useConnectionCompat: () => ({ connection: null }) }));

import { MarketLimitsList } from "@/components/lean/addons/MarketLimitsPanel";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import { limitsView, previewOrder, type LimitsInput, type RiskCfg } from "@/lib/engine/addons/views/limits";
import { quoteFor, LIMIT_TOLERANCE_BPS } from "@/lib/engine/addons/views/quote";
import { planRcTrade, boundRiskCfgs, RC_CFG_SIZE, MAX_OTHER_MARKETS } from "@/lib/engine/addons/views/rc";
import { createAddonsContext } from "@/lib/engine/addons/loader";
import { LeanAdapter } from "@/lib/engine/lean";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { ended } from "../ended";

const U = 1_000_000n;
const k = () => Keypair.generate().publicKey;
const Z = PublicKey.default;
const cfg: RiskCfg = {
  bump: 255, venueMode: 0, attMaxTier: 1, version: 1, percolator: Z, dex: Z, market: Z, lpPortfolio: Z, riskAuth: Z, lpAuth: Z, riskKey: Z, marketId: 0n, lambdaBps: 10_000n, kinkBps: 5_000n,
  utilMaxBps: 200n, spreadBps: 20n, lLaunch: 200n, lTier: 2000n, thr: [5_000_000_000n, 20_000_000_000n, 100_000_000_000n], lev: [500n, 1000n, 2000n], epochSlots: 12n, minAgeSlots: 0n,
  t0Slot: 100n, ceilX100: 200n, ceilSlot: 100n, badDebtSeen: 0n, badDebtSlot: 0n, repLCap: 0n, repNMult: 0n, repDepth: 0n, repSlot: 0n, reportTtl: 216_000n, nFloorAtoms: 200_000_000n, rcLong: 0n, rcShort: 0n, lastTarget: 500n, rxLong: Z, rxShort: Z, padBps: 2000n, rxHeldL: 0n, rxHeldS: 0n,
};
const input: LimitsInput = { cfg, lpEquity: 10_000n * U, lpSigned: 0n, nowSlot: 300n, market: { markPrice: 100n * U, imBps: 500n, mmBps: 250n, minMm: U, status: 0, oiLong: 0n, oiShort: 0n, adlLong: 1_000_000_000n, adlShort: 1_000_000_000n } };
const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 0n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
const item = (o: Partial<MarketItem>): MarketItem => ({
  address: new PublicKey("11111111111111111111111111111112"), label: "Test market", markPrice: 100n * U, funding: fundingView(null as unknown as RelayCfg, fm, 1040n), relayCfg: null,
  limits: limitsView(input), limitsInput: input, riskCfg: k(), position: null, nowSlot: 300n, ...o,
});
const noop = async () => {};

describe("V1: Buy / Sell carry the shown quote as a price limit", () => {
  it("quoteFor: buy limit = expected price + tolerance (rounded up), sell limit = expected price - tolerance; the price is previewOrder's", () => {
    const b = quoteFor(input, true, 2n * U)!, s = quoteFor(input, false, 2n * U)!;
    const pb = previewOrder(input, { buys: true, qty: 2n * U, equity: 10n ** 30n }), ps = previewOrder(input, { buys: false, qty: 2n * U, equity: 10n ** 30n });
    if (!pb.ok || !ps.ok) throw new Error("fixture must preview ok");
    expect(b.px).toBe(pb.execPrice); expect(s.px).toBe(ps.execPrice);
    expect(b.limitPx).toBe((b.px * (10_000n + LIMIT_TOLERANCE_BPS) + 9_999n) / 10_000n); expect(b.limitPx).toBeGreaterThan(b.px);
    expect(s.limitPx).toBe((s.px * (10_000n - LIMIT_TOLERANCE_BPS)) / 10_000n); expect(s.limitPx).toBeLessThan(s.px);
  });
  it("no quote (so no limit) when the preview refuses, the size is empty, or there is no preview input", () => {
    expect(quoteFor({ ...input, nowSlot: 0n, cfg: { ...cfg, minAgeSlots: 500n } }, true, U)).toBeNull();
    expect(quoteFor(input, true, 0n)).toBeNull(); expect(quoteFor(input, true, null)).toBeNull(); expect(quoteFor(null, true, U)).toBeNull();
  });
  it("the panel shows the expected price and the limit, and Buy / Sell hand the SAME limit to the trade call", () => {
    const trade = ended();
    render(<MarketLimitsList connected data={{ items: [item({})], error: null, status: null, actionError: null, busy: null, updateFunding: noop, updateLimits: noop, trade, closePosition: noop }} />);
    const id = "111111", b = quoteFor(input, true, U)!, s = quoteFor(input, false, U)!;
    fireEvent.change(screen.getByTestId(`trade-size-${id}`), { target: { value: "1" } }); // the box now starts at a size that fits the market
    const fmt = (v: bigint) => (Number(v) / 1e6).toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
    expect(screen.getByTestId(`trade-quote-buy-${id}`).textContent).toContain(fmt(b.limitPx));
    expect(screen.getByTestId(`trade-quote-sell-${id}`).textContent).toContain(fmt(s.limitPx));
    fireEvent.click(screen.getByTestId(`trade-buy-${id}`));
    expect(trade).toHaveBeenLastCalledWith(expect.anything(), true, U, b.limitPx, expect.any(Function));
    fireEvent.click(screen.getByTestId(`trade-sell-${id}`));
    expect(trade).toHaveBeenLastCalledWith(expect.anything(), false, U, s.limitPx, expect.any(Function));
    cleanup();
  });
  it("the limit reaches the instruction data (offset 16)", async () => {
    const cfgAddr = k(), P = { percolator: k(), dex: k(), market: k(), lp: k(), rxL: k(), rxS: k(), rc: k() };
    const b = Buffer.alloc(RC_CFG_SIZE); b.writeUInt32LE(0x43524c50, 0); b[7] = 6;
    P.percolator.toBuffer().copy(b, 8); P.dex.toBuffer().copy(b, 40); P.market.toBuffer().copy(b, 72); P.lp.toBuffer().copy(b, 104); P.rxL.toBuffer().copy(b, 464); P.rxS.toBuffer().copy(b, 504);
    const ctx = { conn: { getAccountInfo: async () => ({ data: b, owner: P.rc }) }, lean: { deployment: { programs: { percolator: P.percolator }, dex: P.dex }, client: { getPortfolio: async () => ({ legs: [] }) } }, dep: { risk: { program: P.rc } } } as never;
    const ix = (await planRcTrade(ctx, { owner: k(), account: k(), cfgAddress: cfgAddr, buys: true, qty: 5n, limitPx: 123_456_789n })).instructions[0];
    expect(ix.data.readBigUInt64LE(16)).toBe(123_456_789n);
  });
});

describe("V7: more than 8 other open markets is refused in plain words before any prompt", () => {
  it("throws a readable line instead of building a 21-account instruction", async () => {
    const cfgAddr = k(), P = { percolator: k(), dex: k(), market: k(), lp: k(), rxL: k(), rxS: k(), rc: k() };
    const b = Buffer.alloc(RC_CFG_SIZE); b.writeUInt32LE(0x43524c50, 0); b[7] = 6;
    P.percolator.toBuffer().copy(b, 8); P.dex.toBuffer().copy(b, 40); P.market.toBuffer().copy(b, 72); P.lp.toBuffer().copy(b, 104); P.rxL.toBuffer().copy(b, 464); P.rxS.toBuffer().copy(b, 504);
    const legs = (n: number) => ({ legs: Array.from({ length: n }, () => ({ market: k(), side: 1, rawBasis: 5n })) });
    const market = Buffer.alloc(MARKET_SIZE); market.writeUInt32LE(MAGIC.MARKET, 0);
    // the trader holds n other legs; the LP holds none outside its own market (an RC LP never does, see rc-legs.ts)
    const mk = (n: number, held = legs(n)) => ({ conn: { getAccountInfo: async () => ({ data: b, owner: P.rc }), getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map(() => ({ data: market, owner: P.percolator })) }, lean: { deployment: { programs: { percolator: P.percolator }, dex: P.dex }, client: { getPortfolio: async (key: PublicKey) => (key.equals(P.lp) ? { legs: [] } : held) } }, dep: { risk: { program: P.rc } } }) as never;
    const ok = await planRcTrade(mk(MAX_OTHER_MARKETS), { owner: k(), account: k(), cfgAddress: cfgAddr, buys: true, qty: 1n });
    expect(ok.instructions.at(-1)!.keys).toHaveLength(20); // 8 RefreshLeg in front, then the RC trade
    await expect(planRcTrade(mk(MAX_OTHER_MARKETS + 1), { owner: k(), account: k(), cfgAddress: cfgAddr, buys: true, qty: 1n })).rejects.toThrow(/at most 8 other open markets: close one first/);
  });
});

describe("V3: a cfg listed in the manifest must be owned by the RiskController program", () => {
  it("a listed account owned by someone else is not used", async () => {
    const P = { percolator: k(), dex: k(), market: k(), lp: k(), rc: k() }, good = k(), fake = k();
    const b = Buffer.alloc(RC_CFG_SIZE); b.writeUInt32LE(0x43524c50, 0); b[7] = 6;
    P.percolator.toBuffer().copy(b, 8); P.dex.toBuffer().copy(b, 40); P.market.toBuffer().copy(b, 72); P.lp.toBuffer().copy(b, 104);
    const owners = new Map([[good.toBase58(), P.rc], [fake.toBase58(), k()]]);
    const ctx = { conn: { getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map((x) => ({ data: b, owner: owners.get(x.toBase58()) })) },
      lean: { deployment: { programs: { percolator: P.percolator }, dex: P.dex } }, dep: { risk: { program: P.rc, cfgs: [fake, good] } } } as unknown as AddonsContext;
    const found = await boundRiskCfgs(ctx, P.market);
    expect(found.map((f) => f.address.toBase58())).toEqual([good.toBase58()]);
  });
});

describe("F-A: the add-ons are refused when the quote mint is not 6 decimals", () => {
  it("createAddonsContext throws for 9 decimals and carries on for 6", async () => {
    const lean = Object.create(LeanAdapter.prototype) as LeanAdapter;
    const manifest = { custody: { program: k().toBase58() } };
    (lean as unknown as { deployment: unknown }).deployment = { markets: {} };
    (lean as unknown as { info: () => Promise<unknown> }).info = async () => ({ quoteDecimals: 9 });
    await expect(createAddonsContext({} as never, lean, manifest)).rejects.toThrow(/6 decimals.*has 9/);
    (lean as unknown as { info: () => Promise<unknown> }).info = async () => ({ quoteDecimals: 6 });
    const r = await createAddonsContext({} as never, lean, manifest);
    expect(r?.caps.custody).toBe(true);
  });
});
