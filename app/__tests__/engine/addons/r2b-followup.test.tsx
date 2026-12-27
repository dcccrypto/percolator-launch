// @vitest-environment happy-dom
/** Review round 2 notes on #4051 (N1..N8): cfg owner on the panel path, no unprotected open, unknown wallet position, stall guard, dusted launch address, add-on retry, quote tolerance. No validator. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, fireEvent, cleanup, renderHook, waitFor } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";

vi.mock("@/components/lean/app/LeanAppProvider", async () => (await import("../helpers/trade-page")).provider());
vi.mock("@/hooks/useWalletCompat", async () => (await import("../helpers/trade-page")).walletCompat());
vi.mock("@/components/lean/app/trade/LeanChart", async () => (await import("../helpers/trade-page")).chart());
vi.mock("@/hooks/lean/useIndexStats", async (orig) => (await import("../helpers/trade-page")).indexStats(orig));
vi.mock("next/navigation", async () => (await import("../helpers/trade-page")).navigation());
vi.mock("@/components/lean/app/shared", async (orig) => (await import("../helpers/trade-page")).shared(orig));

import { SeatTicket } from "@/components/lean/addons/SeatTicket";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { page, byId, someone } from "../helpers/trade-page";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import { limitsView, type LimitsInput } from "@/lib/engine/addons/views/limits";
import { quoteFor, tradeGate, opensPosition, STRESS_EQUITY_PCT, LIMIT_TOLERANCE_BPS, NO_PRICES_LINE, NO_PRICES_LINE_CLOSE_ON, NO_POSITION_READ_LINE } from "@/lib/engine/addons/views/quote";
import { planRcExit } from "@/lib/engine/addons/views/rc";
import { riskCfgs } from "@/lib/engine/addons/views/read";
import { fixtureLimits, fixtureCfg } from "./limits-fixture";
import { rcCfgBytes, portfolioBytes, marketBytes, relayOf } from "./rc-bytes";
import { createAddonsContext } from "@/lib/engine/addons/loader";
import { useAddons } from "@/hooks/lean/addons/useAddons";
import { LeanAdapter } from "@/lib/engine/lean";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import type { AddonsContext } from "@/lib/engine/addons/context";

afterEach(() => { cleanup(); __forgetTypedForTest(); });
const U = 1_000_000n;
const k = () => Keypair.generate().publicKey;
const rcBuf = (P: { percolator: PublicKey; dex: PublicKey; market: PublicKey; lp: PublicKey }) => rcCfgBytes({ percolator: P.percolator, dex: P.dex, market: P.market, lpPortfolio: P.lp });

describe("N1: the own cfg path checks owner == RiskController program", () => {
  const P = { percolator: k(), dex: k(), market: k(), lp: k(), rc: k() }, good = k(), fake = k(), b = rcBuf(P);
  it("riskCfgs drops a listed account owned by another program and returns the real owner for the rest (cache seed)", async () => {
    const owners = new Map([[good.toBase58(), P.rc], [fake.toBase58(), k()]]);
    const ctx = { conn: { getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map((x) => ({ data: b, owner: owners.get(x.toBase58()) })) }, dep: { risk: { program: P.rc, cfgs: [fake, good] } } } as unknown as AddonsContext;
    const r = await riskCfgs(ctx);
    expect(r.map((x) => x.address.toBase58())).toEqual([good.toBase58()]);
    expect(r[0].owner.equals(P.rc)).toBe(true);
  });
  const account = k(), pf = portfolioBytes({ dex: P.dex, owner: k() });
  const relayProg = k(), relay = relayOf(relayProg, P.market), market = marketBytes({ marketId: 1n, dex: P.dex, oracleAuth: relay.oracleAuth });
  const mk = (owner: PublicKey) => ({ conn: { getAccountInfo: async (a: PublicKey) => (a.equals(account) ? { data: pf, owner: P.dex } : a.equals(P.market) ? { data: market, owner: P.percolator } : { data: b, owner }), getProgramAccounts: relay.list }, lean: { deployment: { programs: { percolator: P.percolator }, dex: P.dex } }, dep: { feedRelay: relayProg, risk: { program: P.rc } } }) as unknown as AddonsContext;
  it("planRcExit refuses a cfg that the RiskController program does not own", async () => {
    const o = { owner: k(), account, cfgAddress: k() };
    await expect(planRcExit(mk(k()), o)).rejects.toThrow(/not owned by the RiskController program/);
  });
});

describe("N2 / N3 / N7: Buy / Sell and the limit", () => {
  const taker = (signed: bigint, recSigned: bigint): LimitsInput => ({ ...fixtureLimits, taker: { signed, recSigned } });
  it("opensPosition: flat, same side, flip open; a partial or full reduction does not", () => {
    expect([opensPosition(0n, true, U), opensPosition(5n * U, true, U), opensPosition(5n * U, false, 6n * U)]).toEqual([true, true, true]);
    expect([opensPosition(5n * U, false, U), opensPosition(5n * U, false, 5n * U), opensPosition(-5n * U, true, 2n * U)]).toEqual([false, false, false]);
  });
  it("N7: a reduction gets no quote (no limit) and is not blocked", () => {
    const inp = taker(5n * U, 5n * U);
    expect(quoteFor(inp, false, 2n * U)).toBeNull();
    expect(tradeGate(inp, false, 2n * U)).toEqual({ quote: null, block: null });
    expect(quoteFor(inp, true, 2n * U)).not.toBeNull(); // adding to the long opens: it does get one
  });
  it("N2: an order that opens with no preview input, or with a refusing preview, is blocked with a plain line (never sent without a limit)", () => {
    expect(tradeGate(null, true, U)).toEqual({ quote: null, block: NO_PRICES_LINE });
    const gated = { ...fixtureLimits, cfg: { ...fixtureCfg, minAgeSlots: 500n } };
    const g = tradeGate(gated, true, U);
    expect(g.quote).toBeNull(); expect(g.block).toMatch(/would be refused right now: new positions are not open yet/);
    expect(tradeGate(fixtureLimits, true, U).block).toBeNull();
  });
  it("N3: an unknown wallet position blocks Buy / Sell instead of classing a reduction as an open", () => {
    expect(tradeGate(fixtureLimits, false, U, true)).toEqual({ quote: null, block: NO_POSITION_READ_LINE });
  });
  const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 0n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
  const item = (o: Partial<MarketItem>): MarketItem => ({
    address: new PublicKey("11111111111111111111111111111112"), label: "Test", markPrice: 100n * U, funding: fundingView(null as unknown as RelayCfg, fm, 1040n), relayCfg: null,
    limits: limitsView(fixtureLimits), limitsInput: fixtureLimits, riskCfg: k(), position: null, nowSlot: 300n, ...o,
  });
  it("the ticket: limits read failed / wallet position unknown = Long and Short off with the line; Close stays available", async () => {
    const P = fixtureLimits.market.markPrice, seat = { asked: false, askTime: 0n, askSlot: 0n, keys: [], portfolio: k() };
    const held = { address: k(), seat, account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: [{ side: "long", size: U, notional: P, pnl: 0n }] } };
    const desk = (view: unknown) => ({ view, readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: null }, mayTrade: true, knows: true, myKey: null, busy: null, status: null, far: null }) as unknown as SeatDesk;
    const closed = vi.fn(), show = (it0: MarketItem, view: unknown) => { page.wallet = someone(); return render(<SeatTicket it={{ ...it0, bySeat: true, asset: "SOL", markPrice: P }} d={desk(view)} buys setBuys={() => {}} onClose={closed} />); };
    /** more on the side that is held, or flat: an amount of money; on the other side: a size */
    const type = (box = "seat-money") => fireEvent.change(byId(box), { target: { value: "100" } });
    const r = show(item({ limitsInput: null, limits: null, position: { side: "long", notional: 1n } }), held);
    for (const buys of [true, false]) { r.rerender(<SeatTicket it={{ ...item({ limitsInput: null, limits: null }), bySeat: true, asset: "SOL", markPrice: P }} d={desk(held)} buys={buys} setBuys={() => {}} onClose={closed} />); type(buys ? "seat-money" : "seat-size-input"); expect(byId("seat-submit")).toBeDisabled(); expect(byId("seat-stop").textContent).toBe(NO_PRICES_LINE_CLOSE_ON); } // position known: Close is on and the line says so
    expect(byId("seat-open-close")).toBeEnabled();
    cleanup(); __forgetTypedForTest();
    show(item({ walletUnknown: true }), undefined);
    type();
    expect(byId("seat-submit")).toBeDisabled();
    await waitFor(() => expect(byId("seat-stop").textContent).toBe(NO_POSITION_READ_LINE), { timeout: 4_000 });
  }, 10_000);
});

describe("N8: the limit leaves room for a smaller program-side capacity near the kink", () => {
  it("with users near the kink the limit is set from the stressed price, wider than plain price + tolerance, and still tighter than nothing", () => {
    const inp: LimitsInput = { ...fixtureLimits, market: { ...fixtureLimits.market, oiLong: 55n * U } }; // capacity ~100 units: just past the 50% kink
    const q = quoteFor(inp, true, 2n * U)!;
    const plain = (q.px * (10_000n + LIMIT_TOLERANCE_BPS) + 9_999n) / 10_000n;
    expect(q.limitPx).toBeGreaterThan(plain);
    expect(STRESS_EQUITY_PCT).toBe(90n);
    const s = quoteFor({ ...inp, market: { ...inp.market, oiShort: 55n * U } }, false, 2n * U)!;
    expect(s.limitPx).toBeLessThanOrEqual((s.px * 9_900n) / 10_000n);
  });
});

describe("N6: the add-ons after a failed mint read", () => {
  it("N6: a failed mint read is 'not loaded yet' and is retried; the add-ons come on once it succeeds; a real 9-decimals mint stays an error", async () => {
    const lean = Object.create(LeanAdapter.prototype) as LeanAdapter;
    (lean as unknown as { deployment: unknown }).deployment = { markets: {} };
    let calls = 0;
    (lean as unknown as { info: () => Promise<unknown> }).info = async () => { if (++calls === 1) throw new Error("fetch failed"); return { quoteDecimals: 6 }; };
    const manifest = { risk: { program: k().toBase58() } };
    await expect(createAddonsContext({} as never, lean, manifest)).rejects.toThrow(/still loading/);
    calls = 0;
    const { result } = renderHook(() => useAddons(lean, {} as never, manifest, 10));
    await waitFor(() => expect(result.current.caps?.leverageLimits).toBe(true), { timeout: 2000 });
    expect(result.current.error).toBeNull();
    expect(calls).toBeGreaterThanOrEqual(2);
    (lean as unknown as { info: () => Promise<unknown> }).info = async () => ({ quoteDecimals: 9 });
    const r9 = renderHook(() => useAddons(lean, {} as never, { risk: { program: k().toBase58() } }, 10));
    await waitFor(() => expect(r9.result.current.error).toMatch(/6 decimals/));
  });
});
