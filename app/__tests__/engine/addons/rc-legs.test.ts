// @vitest-environment node
/**
 * A trader with a position in market A must be able to order in market B (ui-second-market-1222).
 * Core's Trade (the RC's op 1 calls it) refuses 122 unless every open leg of BOTH portfolios was refreshed in the same slot and its Market is a trailing account
 * (Kernels.lean checkAllLegsFreshLoop / verifyLegFreshAgainstMkt). The RC refreshes nothing, so the app puts a RefreshLeg in front of the RC trade.
 * The on-chain proof (122 without, lands with) is scripts/sm-repro.ts on a local stack; this file pins the instruction lists. No validator.
 */
import { describe, it, expect, vi } from "vitest";
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { companions, IX, SIDE, STATUS, MAGIC, MARKET_SIZE, MktOff } from "@percolator/lean";
import { planRcTrade, rcTradeFlow, closeRcPositionFlow, RC_CFG_SIZE } from "@/lib/engine/addons/views/rc";
import { withRcFreshLegs, isRcTrade, ClosedMarketLegError, CLOSED_MARKET_LEG_TEXT } from "@/lib/engine/addons/views/rc-legs";
import { fixtureLimits, fixtureCfg } from "./limits-fixture";
import { portfolioBytes, marketBytes, testRun, LONG, SHORT } from "../helpers/close-chain";
import type { AddonsContext, AddonFlowDeps } from "@/lib/engine/addons/context";

const { riskController: RC } = companions;
const k = () => Keypair.generate().publicKey;
const P = { percolator: k(), dex: k(), market: k(), lp: k(), rxL: k(), rxS: k(), rcProg: k(), mint: k() };
const cfgAddr = k(), owner = k(), account = k();

const rcCfgBuf = () => {
  const b = Buffer.alloc(RC_CFG_SIZE); b.writeUInt32LE(0x43524c50, 0); b[7] = 6;
  P.percolator.toBuffer().copy(b, 8); P.dex.toBuffer().copy(b, 40); P.market.toBuffer().copy(b, 72); P.lp.toBuffer().copy(b, 104);
  P.rxL.toBuffer().copy(b, 464); P.rxS.toBuffer().copy(b, 504);
  return b;
};
type Leg = { market: PublicKey; side: number; rawBasis: bigint };
const leg = (market: PublicKey, side: number = SIDE.LONG): Leg => ({ market, side, rawBasis: 5n });

/** a Market account as the program lays it out: magic + the status byte (everything else zero) */
const marketBuf = (status: number) => { const b = Buffer.alloc(MARKET_SIZE); b.writeUInt32LE(MAGIC.MARKET, 0); b[MktOff.status] = status; return b; };
const exitSpy = vi.fn();
vi.mock("@percolator/lean", async (orig) => {
  const o = await orig<typeof import("@percolator/lean")>();
  return { ...o,
    companions: { ...o.companions, riskExit: { ...o.companions.riskExit, buildFullExit: (...a: unknown[]) => exitSpy("full", ...a), buildExit: (...a: unknown[]) => exitSpy("part", ...a) } } };
});

const portfolio = (a: PublicKey) => portfolioBytes({ dex: P.dex, owner, market: P.market, side: a.equals(P.lp) ? SHORT : LONG, raw: 5n });
/** `runs`: the codes the test runs of a close are refused with, in turn (then accepted) */
function mkCtx(o: { taker: Leg[]; lp?: Leg[]; status?: Map<string, number>; runs?: number[] }) {
  const reads: string[] = [];
  const ctx = {
    conn: {
      getAccountInfo: async (a: PublicKey) => (a.equals(cfgAddr) ? { data: rcCfgBuf(), owner: P.rcProg } : a.equals(P.market) ? { data: marketBytes({ dex: P.dex }), owner: P.percolator } : a.equals(account) || a.equals(P.lp) ? { data: portfolio(a), owner: P.percolator } : null),
      getSlot: async () => 0, simulateTransaction: async () => testRun(o.runs?.shift() ?? null, portfolio(account)),
      getMultipleAccountsInfo: async (ks: PublicKey[]) => { reads.push(...ks.map((x) => x.toBase58())); return ks.map((x) => ({ data: marketBuf(o.status?.get(x.toBase58()) ?? STATUS.ACTIVE), owner: P.percolator })); },
    },
    lean: {
      deployment: { programs: { percolator: P.percolator }, dex: P.dex, quoteMint: P.mint },
      client: { getPortfolio: async (key: PublicKey) => (key.equals(account) ? { legs: o.taker } : key.equals(P.lp) ? { legs: o.lp ?? [] } : null), vaultAccounts: async () => ({ mint: P.mint, vault: k(), tokenProgram: k() }) },
      isTransientError: (c: number | null) => c === 122 || c === 106 || c === 126, explainError: () => "x",
    },
    dep: { risk: { program: P.rcProg } },
  } as unknown as AddonsContext;
  return { ctx, reads };
}
const open = { owner, account, cfgAddress: cfgAddr, buys: true, qty: 7n };
const refreshOf = (ix: { programId: PublicKey; data: Buffer; keys: { pubkey: PublicKey }[] }) => ix.programId.equals(P.percolator) && ix.data[0] === IX.RefreshLeg ? `${ix.keys[1].pubkey.toBase58()}:${ix.keys[2].pubkey.toBase58()}` : null;

describe("an order in market B while holding a leg in market A", () => {
  const A = k(), B = k();
  it("an opening order carries RefreshLeg(A, trader) before the RC trade and A among the trailing markets", async () => {
    const { ctx } = mkCtx({ taker: [leg(A)] });
    const ixs = (await planRcTrade(ctx, open)).instructions;
    expect(ixs).toHaveLength(2);
    expect(refreshOf(ixs[0] as never)).toBe(`${A.toBase58()}:${account.toBase58()}`);
    expect(ixs[0].keys[0].pubkey.equals(P.dex)).toBe(true); // RefreshLeg [dex, market, portfolio]
    expect(isRcTrade(ixs[1], P.rcProg)).toBe(true);
    expect(ixs[1].keys.slice(12).map((x) => x.pubkey.toBase58())).toEqual([A.toBase58()]);
  });
  it("no other leg: the plan is the RC trade alone, nothing is read for status", async () => {
    const { ctx, reads } = mkCtx({ taker: [] });
    expect((await planRcTrade(ctx, open)).instructions).toHaveLength(1);
    expect(reads).toEqual([]);
  });
  it("a flat leg on another market (position closed, profit not yet paid out) is not an open leg: no refresh", async () => {
    const { ctx } = mkCtx({ taker: [{ market: A, side: SIDE.FLAT, rawBasis: 0n }] });
    expect((await planRcTrade(ctx, open)).instructions).toHaveLength(1);
  });
  it("2, 3 and MAX_LEGS legs: one refresh per other leg, in front of the trade, no duplicates, own market never refreshed", async () => {
    for (const n of [1, 2, 7]) {
      const others = Array.from({ length: n }, k);
      const { ctx } = mkCtx({ taker: [leg(P.market), ...others.map((m) => leg(m))] });
      const ixs = (await planRcTrade(ctx, open)).instructions;
      expect(ixs).toHaveLength(n + 1);
      expect(ixs.slice(0, n).map((i) => refreshOf(i as never))).toEqual(others.map((m) => `${m.toBase58()}:${account.toBase58()}`));
      expect(isRcTrade(ixs[n], P.rcProg)).toBe(true);
      expect(ixs[n].keys).toHaveLength(12 + n);
    }
  });
  it("the LP's legs on other markets are refreshed too and their markets ride along (a market both hold appears once)", async () => {
    const L = k();
    const { ctx } = mkCtx({ taker: [leg(A)], lp: [leg(P.market, SIDE.SHORT), leg(A, SIDE.SHORT), leg(L, SIDE.SHORT)] });
    const ixs = (await planRcTrade(ctx, open)).instructions;
    expect(ixs.slice(0, -1).map((i) => refreshOf(i as never))).toEqual([`${A.toBase58()}:${account.toBase58()}`, `${A.toBase58()}:${P.lp.toBase58()}`, `${L.toBase58()}:${P.lp.toBase58()}`]);
    expect(ixs.at(-1)!.keys.slice(12).map((x) => x.pubkey.toBase58())).toEqual([A.toBase58(), L.toBase58()]);
  });
  it("more than 8 other markets between the trader and the LP: refused before anything is sent, in words", async () => {
    const { ctx } = mkCtx({ taker: [leg(P.market), ...Array.from({ length: 4 }, () => leg(k()))], lp: Array.from({ length: 5 }, () => leg(k(), SIDE.SHORT)) });
    await expect(planRcTrade(ctx, open)).rejects.toThrow(/at most 8 other open markets/);
  });
  it("a leg on a RESOLVED or TOMBSTONED market cannot be refreshed: an opening order is refused in plain words, nothing is sent", async () => {
    for (const st of [STATUS.RESOLVED, STATUS.TOMBSTONED]) {
      const { ctx } = mkCtx({ taker: [leg(A), leg(B)], status: new Map([[B.toBase58(), st]]) });
      const e = await planRcTrade(ctx, open).then(() => null, (x: unknown) => x);
      expect(e).toBeInstanceOf(ClosedMarketLegError);
      expect((e as ClosedMarketLegError).message).toBe(CLOSED_MARKET_LEG_TEXT);
      expect((e as ClosedMarketLegError).market.equals(B)).toBe(true);
    }
  });
  it("a WINDDOWN market (and a stale one: the oracle age is not checked) is refreshed like an active one", async () => {
    const { ctx } = mkCtx({ taker: [leg(A)], status: new Map([[A.toBase58(), STATUS.WINDDOWN]]) });
    expect((await planRcTrade(ctx, open)).instructions).toHaveLength(2);
  });
});

describe("a reduction goes without the refreshes first (priced at the mark Core does not ask; an underwater other leg would refuse its RefreshLeg)", () => {
  const A = k();
  it("reduce-only: the RC trade alone by default, with the refreshes when asked (the flows ask on a retry); a closed leg is skipped, not refused", async () => {
    const { ctx } = mkCtx({ taker: [leg(A), leg(P.market)] });
    expect((await planRcTrade(ctx, { ...open, buys: false, reduceOnly: true })).instructions).toHaveLength(1);
    expect((await planRcTrade(ctx, { ...open, buys: false, reduceOnly: true, refreshOthers: true })).instructions).toHaveLength(2);
    const closed = mkCtx({ taker: [leg(A), leg(P.market)], status: new Map([[A.toBase58(), STATUS.RESOLVED]]) });
    expect((await planRcTrade(closed.ctx, { ...open, buys: false, reduceOnly: true, refreshOthers: true })).instructions).toHaveLength(1);
  });
  it("rcTradeFlow: a reduction is planned without them, and the plan after a 122 refusal carries them; an opening order always carries them", async () => {
    for (const [signed, buys, expected] of [[5_000_000n, false, [false, true]], [null, true, [true, true]]] as const) {
      const seen: (boolean | undefined)[] = [];
      let sends = 0;
      const d = {
        ctx: { conn: {}, lean: { findAccount: async () => ({ address: account }), isTransientError: (c: number | null) => c === 122, explainError: () => "x" }, dep: {} } as never,
        wallet: { publicKey: owner } as never, sleep: async () => {},
        sender: (async () => { if (++sends === 1) throw Object.assign(new Error("custom program error: 0x7a"), { logs: [] }); return { signature: "sig" }; }) as never,
      };
      const io = {
        read: (async () => ({ marketAddress: P.market, input: { ...fixtureLimits, cfg: { ...fixtureCfg, market: P.market }, taker: signed === null ? undefined : { signed, recSigned: signed } } })) as never,
        plan: (async (_c: unknown, p: { refreshOthers?: boolean }) => { seen.push(p.refreshOthers); return { label: "x", signers: [], instructions: [] }; }) as never,
      };
      await rcTradeFlow(d as never, { cfgAddress: cfgAddr, buys, qty: 1_000_000n, relayCfg: null, ...(signed === null ? { limitPx: 1_000_000_000n } : {}) }, io);
      expect(seen).toEqual(expected);
    }
  });
  it("rcTradeFlow: a 106 / 126 retry of a reduction does NOT add the refreshes (council smk1222-r1 F1); only a 122 does, and then they stay", async () => {
    const code = (c: number) => Object.assign(new Error(`custom program error: 0x${c.toString(16)}`), { logs: [] });
    for (const [errs, expected] of [[[106, 106], [false, false, false]], [[126], [false, false]], [[106, 122], [false, false, true]], [[122, 106], [false, true, true]]] as const) {
      const seen: (boolean | undefined)[] = [];
      let sends = 0;
      const d = {
        ctx: { conn: {}, lean: { findAccount: async () => ({ address: account }), isTransientError: (c: number | null) => c === 122 || c === 106 || c === 126, explainError: () => "x" }, dep: {} } as never,
        wallet: { publicKey: owner } as never, sleep: async () => {},
        sender: (async () => { if (sends < errs.length) throw code(errs[sends++]); return { signature: "sig" }; }) as never,
      };
      const io = {
        read: (async () => ({ marketAddress: P.market, input: { ...fixtureLimits, cfg: { ...fixtureCfg, market: P.market }, taker: { signed: 5_000_000n, recSigned: 5_000_000n } } })) as never,
        plan: (async (_c: unknown, p: { refreshOthers?: boolean }) => { seen.push(p.refreshOthers); return { label: "x", signers: [], instructions: [] }; }) as never,
      };
      await rcTradeFlow(d as never, { cfgAddress: cfgAddr, buys: false, qty: 1_000_000n, relayCfg: null }, io);
      expect(seen).toEqual(expected);
    }
  });
});

describe("close / reduce through the exit route", () => {
  const A = k(), B = k();
  const trade = () => RC.trade(P.rcProg, { cfg: cfgAddr, percolator: P.percolator, dex: P.dex, market: P.market, lpPortfolio: P.lp, rxLong: P.rxL, rxShort: P.rxS, rcPda: k(), takerPortfolio: account, takerOwner: owner, takerBuys: false, qty: 1n, markets: [A, B], reduceOnly: true });
  const other = (op: number) => new TransactionInstruction({ programId: P.rcProg, keys: [], data: Buffer.from([op]) });
  it("withRcFreshLegs puts the refreshes before EACH RC trade of an exit list once, and leaves other instructions alone", async () => {
    const { ctx } = mkCtx({ taker: [leg(A), leg(B), leg(P.market)] });
    const out = await withRcFreshLegs(ctx, [trade(), other(13), trade()], { strict: false });
    expect(out.map((i) => refreshOf(i as never) ?? (isRcTrade(i, P.rcProg) ? "T" : "o"))).toEqual([`${A.toBase58()}:${account.toBase58()}`, `${B.toBase58()}:${account.toBase58()}`, "T", "o", "T"]);
  });
  it("no RC trade in the list (a dead-leg exit): returned as is, nothing read", async () => {
    const { ctx, reads } = mkCtx({ taker: [leg(A)] });
    const list = [other(2)];
    expect(await withRcFreshLegs(ctx, list, { strict: false })).toBe(list);
    expect(reads).toEqual([]);
  });
  it("closeRcPositionFlow tries the client's exit as is first, and with the refreshes once a test run is refused 122; that one is sent", async () => {
    exitSpy.mockResolvedValue({ steps: [{ op: "trade" }], ixs: [trade()], desc: ["x"], ec: 3 });
    const { ctx } = mkCtx({ taker: [leg(A), leg(B), leg(P.market)], runs: [122] });
    (ctx.lean as unknown as { findAccount: unknown }).findAccount = async () => ({ address: account });
    const lens: number[] = [];
    const d = {
      ctx, wallet: { publicKey: owner } as never, sleep: async () => {},
      sender: (async (a: { plan: { instructions: unknown[] } }) => { lens.push(a.plan.instructions.length); return "sig"; }) as never,
    };
    const r = await closeRcPositionFlow(d as unknown as AddonFlowDeps, { cfgAddress: cfgAddr });
    expect(r.signature).toBe("sig");
    expect(lens).toEqual([3]); // 2 RefreshLeg + the trade; the trade alone was never sent
  });
  it("closeRcPositionFlow: a 106 retry does not add the refreshes (F1)", async () => {
    exitSpy.mockResolvedValue({ steps: [{ op: "trade" }], ixs: [trade()], desc: ["x"], ec: 0 });
    const { ctx } = mkCtx({ taker: [leg(A), leg(B), leg(P.market)] });
    (ctx.lean as unknown as { findAccount: unknown; isTransientError: unknown }).findAccount = async () => ({ address: account });
    (ctx.lean as unknown as { isTransientError: unknown }).isTransientError = (c: number | null) => c === 122 || c === 106;
    const lens: number[] = [];
    let sends = 0;
    const d = {
      ctx, wallet: { publicKey: owner } as never, sleep: async () => {},
      sender: (async (a: { plan: { instructions: unknown[] } }) => { lens.push(a.plan.instructions.length); if (++sends <= 2) throw Object.assign(new Error("custom program error: 0x6a"), { logs: [] }); return "sig"; }) as never,
    };
    await closeRcPositionFlow(d as unknown as AddonFlowDeps, { cfgAddress: cfgAddr });
    expect(lens).toEqual([1, 1, 1]);
  });
});
