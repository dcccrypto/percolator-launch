// @vitest-environment node
/** RiskController + FeedRelay v3 plans: account counts / flags against the client, crank read-back, exit through risk-exit. No validator. */
import { describe, it, expect, vi } from "vitest";
import { Keypair, PublicKey, SystemProgram, TransactionInstruction } from "@solana/web3.js";
import { companions } from "@percolator/lean";
import { rcCfgBytes, portfolioBytes, marketBytes, relayOf } from "./rc-bytes";

const exitSpy = vi.fn();
vi.mock("@percolator/lean", async (orig) => {
  const o = await orig<typeof import("@percolator/lean")>();
  return { ...o, companions: { ...o.companions, riskExit: { ...o.companions.riskExit, buildExit: (...a: unknown[]) => exitSpy(...a) } } };
});
import { planCrankRelay, crankRelayFlow, planRcTrade, planRcExit, recSigned, RC_CFG_SIZE, RELAY_CFG_SIZE, NO_PROOF_LINE, __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import type { AddonsContext, AddonFlowDeps } from "@/lib/engine/addons/context";

const { riskController: RC, feedRelay: F } = companions;
const k = () => Keypair.generate().publicKey;
const P = { percolator: k(), dex: k(), market: k(), lp: k(), relayProg: k(), rcProg: k(), root: k(), source: k(), mint: k() };
const cfgAddr = k(), relayCfg = k();
const relay = relayOf(P.relayProg, P.market);

const rcCfgBuf = () => rcCfgBytes({ percolator: P.percolator, dex: P.dex, market: P.market, lpPortfolio: P.lp, marketId: 10n });
const relayBuf = (o: { version?: number; count?: bigint } = {}) => {
  const b = Buffer.alloc(RELAY_CFG_SIZE); b.writeUInt32LE(0x594c5246, 0); b[4] = o.version ?? 3; b[6] = 1; P.market.toBuffer().copy(b, 232); P.source.toBuffer().copy(b, 72);
  b.writeBigUInt64LE(o.count ?? 0n, 320); return b;
};
const mkCtx = (accounts: Map<string, Buffer>): AddonsContext => ({
  conn: {
    getAccountInfo: async (a: PublicKey) => { const d = a.equals(P.market) ? marketBytes({ marketId: 10n, dex: P.dex, oracleAuth: relay.oracleAuth }) : accounts.get(a.toBase58()); return d ? { data: d, owner: a.equals(P.market) ? P.percolator : P.rcProg } : null; },
    getProgramAccounts: relay.list,
  },
  lean: { deployment: { programs: { percolator: P.percolator }, dex: P.dex, quoteMint: P.mint } },
  dep: { feedRelay: P.relayProg, relayRoot: P.root, risk: { program: P.rcProg } },
}) as never;

describe("FeedRelay v3 crank", () => {
  it("is the 6-account crank with the relay root, data [3]", async () => {
    const ctx = mkCtx(new Map([[relayCfg.toBase58(), relayBuf()]]));
    const plan = await planCrankRelay(ctx, { cfg: relayCfg });
    const ix = plan.instructions[0];
    expect(ix.keys).toHaveLength(6);
    expect(ix.keys[5].pubkey.equals(P.root)).toBe(true);
    expect(ix.keys[2].pubkey.equals(P.source)).toBe(true);
    expect(ix.keys[3].pubkey.equals(F.deriveRelayPda(P.relayProg, relayCfg)[0])).toBe(true);
    expect([...ix.data]).toEqual([3]);
  });
  it("refuses a relay that is not version 3", async () => {
    await expect(planCrankRelay(mkCtx(new Map([[relayCfg.toBase58(), relayBuf({ version: 2 })]])), { cfg: relayCfg })).rejects.toThrow(/version 2/);
  });
  it("crankLanded read-back: a held crank (success, crankCount unchanged) is reported as held, a landed one (crankCount + 1) as landed", async () => {
    for (const [after, landed] of [[0n, false], [1n, true]] as const) {
      const accounts = new Map([[relayCfg.toBase58(), relayBuf({ count: 0n })]]);
      const ctx = mkCtx(accounts);
      const msgs: string[] = [];
      const d = { ctx, wallet: { publicKey: k() }, onStatus: (m: string) => msgs.push(m),
        sender: async () => { accounts.set(relayCfg.toBase58(), relayBuf({ count: after })); return "SIG"; } } as unknown as AddonFlowDeps;
      (ctx.lean as { isTransientError?: unknown }).isTransientError = () => false;
      const r = await crankRelayFlow(d, relayCfg);
      expect(r).toEqual({ signature: "SIG", landed });
      expect(msgs.at(-1)).toMatch(landed ? /updated/ : /held/);
    }
  });
});

describe("RC trade", () => {
  const owner = k(), account = k(), m1 = k(), m2 = k();
  const places = [{ market: m1, marketId: 3n }, { market: m2, marketId: 12n }, { market: P.market, marketId: 10n }];
  const world = (held = places) => mkCtx(new Map([[cfgAddr.toBase58(), rcCfgBuf()], [account.toBase58(), portfolioBytes({ dex: P.dex, owner, places: held })]]));
  it("a stranger's lamports at the trader's record address: the record is made first, so the order is not refused (1032); nothing extra for a free address or a record of ours", async () => {
    const [rec] = RC.deriveTakerRec(P.rcProg, cfgAddr, account), base = world([]), read = base.conn.getAccountInfo;
    const plan = async (info: object | null) => {
      const ctx = { ...base, conn: { ...base.conn, getAccountInfo: async (a: PublicKey) => (a.equals(rec) ? info : read(a)) } } as unknown as AddonsContext;
      return (await planRcTrade(ctx, { owner, account, cfgAddress: cfgAddr, buys: true, qty: 7n, limitPx: 99n })).instructions;
    };
    const plain = await plan(null), dusted = await plan({ data: Buffer.alloc(0), owner: SystemProgram.programId, lamports: 1 });
    expect(await plan({ data: Buffer.alloc(RC.REC_SIZE), owner: P.rcProg, lamports: 1_447_680 })).toHaveLength(plain.length);
    expect(dusted).toHaveLength(plain.length + 3);
    expect(dusted[0].programId.equals(SystemProgram.programId) && dusted[0].keys[1].pubkey.equals(rec)).toBe(true);
    expect(dusted.slice(1, 3).every((i) => i.programId.equals(P.rcProg) && i.data[0] === 7)).toBe(true);
    expect(dusted.at(-1)!.data.equals(plain.at(-1)!.data)).toBe(true);
  });
  it("is 10 + m accounts (cfg, percolator, dex, market, LP, RC PDA, taker, owner, record, system + m other markets), reduce-only sets flag bit 0, the data carries qty and limit", async () => {
    const openPlan = (await planRcTrade(world(), { owner, account, cfgAddress: cfgAddr, buys: true, qty: 7n, limitPx: 99n })).instructions;
    expect(openPlan).toHaveLength(1 + 2); // Core RefreshPortfolio (ui-second-market-1222), the price check, then the RC trade
    expect(openPlan[1].data[0]).toBe(9); expect(openPlan[1].keys.slice(2).map((x) => x.pubkey.toBase58())).toEqual([relay.proof.relayCfg, relay.proof.feed].map((x) => x.toBase58()));
    const open = openPlan.at(-1)!;
    expect(open.programId.equals(P.rcProg)).toBe(true);
    expect(open.keys).toHaveLength(10 + 2);
    expect(open.keys.slice(0, 8).map((x) => x.pubkey.toBase58())).toEqual([cfgAddr, P.percolator, P.dex, P.market, P.lp, RC.deriveRcPda(P.rcProg, cfgAddr)[0], account, owner].map((x) => x.toBase58()));
    expect(open.keys[8].pubkey.equals(RC.deriveTakerRec(P.rcProg, cfgAddr, account)[0])).toBe(true);
    expect(open.keys[7].isSigner).toBe(true);
    expect(open.keys.slice(10).map((x) => x.pubkey.toBase58())).toEqual([m1, m2].map((x) => x.toBase58()));
    expect(open.data[0]).toBe(1); expect(open.data[1]).toBe(1); expect(open.data[2]).toBe(1); expect(open.data[3]).toBe(0);
    expect(open.data.readBigUInt64LE(8)).toBe(7n);
    expect(open.data.readBigUInt64LE(16)).toBe(99n);
    const red = (await planRcTrade(world(), { owner, account, cfgAddress: cfgAddr, buys: false, qty: 7n, reduceOnly: true })).instructions.at(-1)!;
    expect(red.data[3]).toBe(1); expect(red.data[1]).toBe(0);
    const flat = (await planRcTrade(world([]), { owner, account, cfgAddress: cfgAddr, buys: true, qty: 1n, limitPx: 99n })).instructions;
    expect(flat).toHaveLength(2); // the price check and the RC trade, no refresh
    expect(flat[1].keys).toHaveLength(10);
  });
  it("an order that is not reduce-only has to name its price limit: without one nothing is built", async () => {
    for (const limitPx of [undefined, 0n]) await expect(planRcTrade(world(), { owner, account, cfgAddress: cfgAddr, buys: true, qty: 7n, limitPx })).rejects.toThrow(/limitPx/);
  });
  it("refuses before any wallet prompt when the size is zero or the trading account does not exist", async () => {
    await expect(planRcTrade(world(), { owner, account, cfgAddress: cfgAddr, buys: true, qty: 0n })).rejects.toThrow(/> 0/);
    await expect(planRcTrade(world(), { owner, account: k(), cfgAddress: cfgAddr, buys: true, qty: 1n })).rejects.toThrow(/trading account not found/);
  });
  it("without a relay an order that opens is not built", async () => {
    const bare = world(), ctx = { ...bare, dep: { risk: { program: P.rcProg } } } as AddonsContext;
    __clearProofsForTest();
    await expect(planRcTrade(ctx, { owner, account, cfgAddress: cfgAddr, buys: true, qty: 7n, limitPx: 99n })).rejects.toThrow(NO_PROOF_LINE);
  });
  it("a search for the relay that fails stops an opening order in plain words, and never a close", async () => {
    const bare = world(), ctx = { ...bare, conn: { ...bare.conn, getProgramAccounts: async () => { throw new Error("429"); } } } as unknown as AddonsContext;
    __clearProofsForTest(); exitSpy.mockResolvedValueOnce({ ixs: [{}], steps: [], desc: [], rest: 0n });
    await expect(planRcTrade(ctx, { owner, account, cfgAddress: cfgAddr, buys: true, qty: 7n, limitPx: 99n })).rejects.toThrow(NO_PROOF_LINE);
    expect((await planRcExit(ctx, { owner, account, cfgAddress: cfgAddr })).instructions).toHaveLength(1);
  });
  it("cfg size is the v7 472", () => { expect(RC_CFG_SIZE).toBe(472); expect(RC.RC_CFG_SIZE).toBe(472); });
});

describe("RC exit (risk-exit buildExit)", () => {
  const owner = k(), account = k();
  const ix = new TransactionInstruction({ programId: P.rcProg, keys: [], data: Buffer.from([1]) });
  const world = () => mkCtx(new Map([[cfgAddr.toBase58(), rcCfgBuf()]]));
  it("full close passes the pool's addresses, the RC PDA and the holder; the plan carries the client's instructions and steps", async () => {
    const steps = [{ op: "trade", buys: false, qty: 1n }];
    exitSpy.mockResolvedValueOnce({ steps, ixs: [ix], desc: ["x"] });
    const plan = await planRcExit(world(), { owner, account, cfgAddress: cfgAddr });
    const [, a, q] = exitSpy.mock.calls.at(-1)!;
    expect(a).toEqual({ program: P.rcProg, cfg: cfgAddr, percolator: P.percolator, dex: P.dex, market: P.market, lpPortfolio: P.lp, rcPda: RC.deriveRcPda(P.rcProg, cfgAddr)[0], holderPortfolio: account, holderOwner: owner, feedProof: relay.proof });
    expect(q).toBeUndefined(); // the SDK's default: everything
    expect(plan.label).toBe("close position");
    expect(plan.instructions).toEqual([ix]); expect(plan.steps).toEqual(steps);
  });
  it("a partial qty is passed on, and an empty route says there is nothing to close", async () => {
    exitSpy.mockResolvedValueOnce({ steps: [], ixs: [ix], desc: [] });
    const plan = await planRcExit(world(), { owner, account, cfgAddress: cfgAddr, qty: 5n });
    expect(exitSpy.mock.calls.at(-1)![2]).toBe(5n);
    expect(plan.label).toBe("reduce position");
    exitSpy.mockResolvedValueOnce({ steps: [], ixs: [], desc: [] });
    await expect(planRcExit(world(), { owner, account, cfgAddress: cfgAddr })).rejects.toThrow(/no position to close/);
  });
});

describe("TakerRec raw basis", () => {
  const m = { oiLong: 50n, oiShort: 100n, rawBasisLong: 100n, rawBasisShort: 100n };
  it("converts a record to effective units with effCeil (a long side cut by a liquidation), negative for a short", () => {
    expect(recSigned({ isLong: true, mag: 11n }, m)).toBe(RC.effCeil(11n, 50n, 100n)); // ceil(11 * 50 / 100) = 6
    expect(recSigned({ isLong: true, mag: 11n }, m)).toBe(6n);
    expect(recSigned({ isLong: false, mag: 11n }, m)).toBe(-11n);
  });
});
