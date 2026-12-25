// @vitest-environment node
/**
 * A trader with a position in market A must be able to order in market B (ui-second-market-1222).
 * Core wants the trader's whole account settled in the same transaction: the SDK puts one Core RefreshPortfolio (every place in use) in front of the
 * RC trade and names the other markets as trailing accounts (companions/risk-exit `orderIxs`). This file pins the instruction lists. No validator.
 */
import { describe, it, expect, vi } from "vitest";
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { companions, refreshPortfolio, SIDE, MktOff } from "@percolator/lean";
import { planRcTrade, rcTradeFlow, closeRcPositionFlow, MAX_OTHER_MARKETS } from "@/lib/engine/addons/views/rc";
import { fixtureLimits, fixtureCfg } from "./limits-fixture";
import { rcCfgBytes, portfolioBytes, marketBytes, relayOf, type Place } from "./rc-bytes";
import type { AddonsContext, AddonFlowDeps } from "@/lib/engine/addons/context";

const { riskController: RC } = companions;
const k = () => Keypair.generate().publicKey;
const P = { percolator: k(), dex: k(), market: k(), lp: k(), rcProg: k(), mint: k() };
const cfgAddr = k(), owner = k(), account = k();
const OWN = 10n; // the traded market's number
const relayProg = k(), relay = relayOf(relayProg, P.market);

const exitSpy = vi.fn();
vi.mock("@percolator/lean", async (orig) => {
  const o = await orig<typeof import("@percolator/lean")>();
  return { ...o,
    companions: { ...o.companions, riskExit: { ...o.companions.riskExit, buildExit: (...a: unknown[]) => exitSpy(...a) } } };
});

/** the traded market with open interest, so that a position in it is worth something */
const ownMarket = () => { const b = marketBytes({ marketId: OWN, dex: P.dex, oracleAuth: relay.oracleAuth }); for (const o of [MktOff.oiLong, MktOff.rawBasisLong]) b.writeBigUInt64LE(100n, o); return b; };
function mkCtx(o: { places: Place[] }) {
  const ctx = {
    conn: {
      getAccountInfo: async (a: PublicKey) => (a.equals(cfgAddr) ? { data: rcCfgBytes({ ...P, lpPortfolio: P.lp, marketId: OWN }), owner: P.rcProg }
        : a.equals(P.market) ? { data: ownMarket(), owner: P.percolator }
        : a.equals(account) ? { data: portfolioBytes({ dex: P.dex, owner, places: o.places }), owner: P.percolator } : null),
      getProgramAccounts: relay.list,
    },
    lean: {
      deployment: { programs: { percolator: P.percolator }, dex: P.dex, quoteMint: P.mint },
      isTransientError: (c: number | null) => c === 122 || c === 106, explainError: () => "x",
    },
    dep: { feedRelay: relayProg, risk: { program: P.rcProg } },
  } as unknown as AddonsContext;
  return { ctx };
}
const open = { owner, account, cfgAddress: cfgAddr, buys: true, qty: 7n, limitPx: 99n };
const rcTrade = (ix: TransactionInstruction) => ix.programId.equals(P.rcProg) && ix.data[0] === 1;
/** the price check in front of an order that no record covers */
const feedCheck = (ix: TransactionInstruction) => ix.programId.equals(P.rcProg) && ix.data[0] === 9 && ix.keys[2].pubkey.equals(relay.proof.relayCfg) && ix.keys[3].pubkey.equals(relay.proof.feed);
/** the RC trade's trailing accounts: what follows the 10 fixed ones */
const trailing = (ix: TransactionInstruction) => ix.keys.slice(10).map((x) => x.pubkey.toBase58());
const place = (market: PublicKey, marketId: bigint, o: Partial<Place> = {}): Place => ({ market, marketId, side: SIDE.LONG, ...o });
const expectRefresh = (ix: TransactionInstruction, markets: { market: PublicKey; marketId: bigint }[]) => {
  const byNumber = [...markets].sort((a, b) => Number(a.marketId - b.marketId)).map((m) => m.market);
  const want = refreshPortfolio(P.percolator, { dex: P.dex, portfolio: account, markets: byNumber });
  expect(ix.programId.equals(P.percolator)).toBe(true);
  expect(Buffer.from(ix.data).equals(Buffer.from(want.data))).toBe(true);
  expect(ix.keys.map((x) => x.pubkey.toBase58())).toEqual(want.keys.map((x) => x.pubkey.toBase58()));
};

describe("an order in market B while holding a leg in market A", () => {
  const A = k(), B = k();
  it("an opening order carries RefreshPortfolio(trader) before the RC trade and A among the trailing markets", async () => {
    const { ctx } = mkCtx({ places: [place(A, 2n)] });
    const ixs = (await planRcTrade(ctx, open)).instructions;
    expect(ixs).toHaveLength(3);
    expectRefresh(ixs[0], [{ market: A, marketId: 2n }]);
    expect(feedCheck(ixs[1])).toBe(true);
    expect(rcTrade(ixs[2])).toBe(true);
    expect(trailing(ixs[2])).toEqual([A.toBase58()]);
    expect(ixs[2].data[2]).toBe(1); // how many of the others come before the traded market
  });
  it("no other leg: the plan is the price check and the RC trade, no refresh", async () => {
    for (const places of [[], [place(P.market, OWN)]]) {
      const ixs = (await planRcTrade(mkCtx({ places }).ctx, open)).instructions;
      expect(ixs).toHaveLength(2);
      expect(feedCheck(ixs[0])).toBe(true);
      expect(rcTrade(ixs[1])).toBe(true);
      expect(trailing(ixs[1])).toEqual([]);
    }
  });
  it("a flat place on another market that still holds unpaid profit is a place in use: it is settled and named too", async () => {
    const { ctx } = mkCtx({ places: [place(A, 2n, { side: SIDE.FLAT, rawBasis: 0n, posPnl: 9n })] });
    const ixs = (await planRcTrade(ctx, open)).instructions;
    expect(ixs).toHaveLength(3);
    expectRefresh(ixs[0], [{ market: A, marketId: 2n }]);
    expect(trailing(ixs[2])).toEqual([A.toBase58()]);
  });
  it("1, 2 and 7 other legs (a full account): one refresh of all places, the others trailing in market-number order, own market not among them", async () => {
    for (const n of [1, 2, 7]) {
      const others = Array.from({ length: n }, (_, i) => ({ market: k(), marketId: BigInt(20 - i) }));
      const { ctx } = mkCtx({ places: [place(P.market, OWN), ...others.map((o) => place(o.market, o.marketId))] });
      const ixs = (await planRcTrade(ctx, open)).instructions;
      expect(ixs).toHaveLength(3);
      expectRefresh(ixs[0], [{ market: P.market, marketId: OWN }, ...others]);
      expect(trailing(ixs[2])).toEqual([...others].reverse().map((o) => o.market.toBase58()));
    }
  });
  it("the limit on other markets is the program's", () => expect(MAX_OTHER_MARKETS).toBe(RC.MAX_OTHERS));
  it("a reduction carries the refresh too, with the reduce-only flag", async () => {
    const { ctx } = mkCtx({ places: [place(A, 2n), place(B, 3n), place(P.market, OWN)] });
    const ixs = (await planRcTrade(ctx, { ...open, buys: false, limitPx: undefined, reduceOnly: true })).instructions;
    expect(ixs).toHaveLength(3);
    expect(feedCheck(ixs[1])).toBe(true); // no record covers it, so the program wants the price check
    expect(rcTrade(ixs[2])).toBe(true);
    expect(ixs[2].data[3]).toBe(1);
  });
  it("Core's 122 (a position elsewhere could not be brought up to date) is shown in plain words and not retried", async () => {
    let sends = 0;
    const d = {
      ctx: { conn: {}, lean: { findAccount: async () => ({ address: account }), isTransientError: () => false, explainError: () => "x" }, dep: {} } as never,
      wallet: { publicKey: owner } as never, sleep: async () => {},
      sender: (async () => { sends++; throw new Error("custom program error: 0x7a"); }) as never,
    };
    const io = {
      read: (async () => ({ marketAddress: P.market, input: { ...fixtureLimits, cfg: { ...fixtureCfg, market: P.market } } })) as never,
      plan: (async () => ({ label: "x", signers: [], instructions: [] })) as never,
    };
    await expect(rcTradeFlow(d as never, { cfgAddress: cfgAddr, buys: true, qty: 1_000_000n, limitPx: 1_000_000_000n, relayCfg: null }, io))
      .rejects.toThrow(/positions on another market could not be brought up to date.*\(122\)/);
    expect(sends).toBe(1);
  });
});

describe("close / reduce through the exit route", () => {
  const exit = () => new TransactionInstruction({ programId: P.rcProg, keys: [], data: Buffer.from([1]) });
  it("closeRcPositionFlow sends the client's exit as is; a 106 is retried once with the same instructions", async () => {
    exitSpy.mockReset().mockResolvedValue({ steps: [{ op: "trade" }], ixs: [exit()], desc: ["x"], rest: 0n });
    const { ctx } = mkCtx({ places: [place(P.market, OWN)] });
    (ctx.lean as unknown as { findAccount: unknown }).findAccount = async () => ({ address: account });
    const lens: number[] = [];
    let sends = 0;
    const d = {
      ctx, wallet: { publicKey: owner } as never, sleep: async () => {},
      sender: (async (a: { plan: { instructions: unknown[] } }) => { lens.push(a.plan.instructions.length); if (++sends === 1) throw new Error("custom program error: 0x6a"); return "sig"; }) as never,
    };
    // the base adapter does not treat 106 as transient here: the retry is the flow's own reduce-on-stale policy
    (ctx.lean as unknown as { isTransientError: unknown }).isTransientError = () => false;
    const r = await closeRcPositionFlow(d as unknown as AddonFlowDeps, { cfgAddress: cfgAddr });
    expect(r.signature).toBe("sig");
    expect(lens).toEqual([1, 1]);
  });
});
