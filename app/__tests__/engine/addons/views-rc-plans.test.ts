// @vitest-environment node
/** RiskController + FeedRelay v3 plans: account counts / flags against the client, crank read-back, exit through risk-exit. No validator. */
import { describe, it, expect, vi } from "vitest";
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { companions } from "@percolator/lean";
import { rcCfgBytes, marketBytes, relayOf } from "./rc-bytes";

const exitSpy = vi.fn();
vi.mock("@percolator/lean", async (orig) => {
  const o = await orig<typeof import("@percolator/lean")>();
  return { ...o, companions: { ...o.companions, riskExit: { ...o.companions.riskExit, buildExit: (...a: unknown[]) => exitSpy(...a) } } };
});
import { planCrankRelay, crankRelayFlow, planRcExit, recSigned, RC_CFG_SIZE, RELAY_CFG_SIZE, __clearProofsForTest } from "@/lib/engine/addons/views/rc";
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

describe("RC relay search", () => {
  const owner = k(), account = k();
  it("a search for the relay that fails never stops a close", async () => {
    const bare = mkCtx(new Map([[cfgAddr.toBase58(), rcCfgBuf()]])), ctx = { ...bare, conn: { ...bare.conn, getProgramAccounts: async () => { throw new Error("429"); } } } as unknown as AddonsContext;
    __clearProofsForTest(); exitSpy.mockResolvedValueOnce({ ixs: [{}], steps: [], desc: [], rest: 0n });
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
    expect(a).toEqual({ program: P.rcProg, cfg: cfgAddr, percolator: P.percolator, dex: P.dex, market: P.market, lpPortfolio: P.lp, rcPda: RC.deriveRcPda(P.rcProg, cfgAddr)[0], holderPortfolio: account, holderOwner: owner, feedProof: { ...relay.proof, /* the price alone: only a token's own market needs the look at its pool in front (c51) */ crank: [expect.any(TransactionInstruction)] } });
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
