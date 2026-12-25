// @vitest-environment node
/** RC v8 + FeedRelay v3 plans: account counts / flags against the client, crank read-back, exit through risk-exit. No validator. */
import { describe, it, expect, vi } from "vitest";
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { companions, MAGIC, MARKET_SIZE } from "@percolator/lean";
const activeMarket = () => { const b = Buffer.alloc(MARKET_SIZE); b.writeUInt32LE(MAGIC.MARKET, 0); return b; };

const exitSpy = vi.fn();
vi.mock("@percolator/lean", async (orig) => {
  const o = await orig<typeof import("@percolator/lean")>();
  return { ...o, companions: { ...o.companions, riskExit: { ...o.companions.riskExit, buildFullExit: (...a: unknown[]) => exitSpy("full", ...a), buildExit: (...a: unknown[]) => exitSpy("part", ...a) } } };
});
import { planCrankRelay, crankRelayFlow, planRcTrade, planRcExit, recSigned, RC_CFG_SIZE, RELAY_CFG_SIZE } from "@/lib/engine/addons/views/rc";
import { portfolioBytes, marketBytes } from "../helpers/close-chain";
import type { AddonsContext, AddonFlowDeps } from "@/lib/engine/addons/context";

const { riskController: RC, feedRelay: F } = companions;
const k = () => Keypair.generate().publicKey;
const P = { percolator: k(), dex: k(), market: k(), lp: k(), rxL: k(), rxS: k(), relayProg: k(), rcProg: k(), root: k(), source: k(), mint: k() };
const cfgAddr = k(), relayCfg = k(), holder = k();

const rcCfgBuf = (rx = true) => {
  const b = Buffer.alloc(RC_CFG_SIZE); b.writeUInt32LE(0x43524c50, 0); b[7] = 6;
  P.percolator.toBuffer().copy(b, 8); P.dex.toBuffer().copy(b, 40); P.market.toBuffer().copy(b, 72); P.lp.toBuffer().copy(b, 104);
  if (rx) { P.rxL.toBuffer().copy(b, 464); P.rxS.toBuffer().copy(b, 504); }
  return b;
};
const relayBuf = (o: { version?: number; count?: bigint } = {}) => {
  const b = Buffer.alloc(RELAY_CFG_SIZE); b.writeUInt32LE(0x594c5246, 0); b[4] = o.version ?? 3; b[6] = 1; P.market.toBuffer().copy(b, 232); P.source.toBuffer().copy(b, 72);
  b.writeBigUInt64LE(o.count ?? 0n, 320); return b;
};
const mkCtx = (accounts: Map<string, Buffer>, taker: unknown = { legs: [] }): AddonsContext => ({
  conn: { getAccountInfo: async (a: PublicKey) => { const d = accounts.get(a.toBase58()) ?? (a.equals(P.market) ? marketBytes({ dex: P.dex }) : a.equals(P.lp) || a.equals(holder) ? portfolioBytes({ dex: P.dex, owner: P.lp, market: P.market, side: a.equals(holder) ? 1 : 2, raw: 5n }) : null); return d ? { data: d, owner: P.rcProg } : null; }, getSlot: async () => 0, getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map(() => ({ data: activeMarket(), owner: P.percolator })) },
  lean: { deployment: { programs: { percolator: P.percolator }, dex: P.dex, quoteMint: P.mint }, client: { getPortfolio: async (key: PublicKey) => (key.equals(P.lp) ? { legs: [] } : taker), vaultAccounts: async () => ({ mint: P.mint, vault: k(), tokenProgram: k() }) } },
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

describe("RC v8 trade", () => {
  const owner = k(), account = k(), m1 = k(), m2 = k();
  const taker = (legs: PublicKey[]) => ({ legs: legs.map((market) => ({ market, side: 1, rawBasis: 5n })) });
  it("is 12 + m accounts (rxLong, rxShort, takerRec, system + m other open markets), reduce-only sets flag bit 0, the data carries qty and limit", async () => {
    const ctx = mkCtx(new Map([[cfgAddr.toBase58(), rcCfgBuf()]]), taker([m1, m2, P.market]));
    const openPlan = (await planRcTrade(ctx, { owner, account, cfgAddress: cfgAddr, buys: true, qty: 7n })).instructions;
    expect(openPlan).toHaveLength(2 + 1); // RefreshLeg for each of the 2 other open markets (ui-second-market-1222), then the RC trade
    const open = openPlan.at(-1)!;
    expect(open.keys).toHaveLength(12 + 2);
    expect(open.keys[5].pubkey.equals(P.rxL) && open.keys[6].pubkey.equals(P.rxS)).toBe(true);
    expect(open.keys[10].pubkey.equals(RC.deriveTakerRec(P.rcProg, cfgAddr, account)[0])).toBe(true);
    expect(open.keys[9].isSigner).toBe(true);
    expect(open.data[0]).toBe(1); expect(open.data[1]).toBe(1); expect(open.data[3]).toBe(0);
    expect(open.data.readBigUInt64LE(8)).toBe(7n);
    const red = (await planRcTrade(ctx, { owner, account, cfgAddress: cfgAddr, buys: false, qty: 7n, reduceOnly: true })).instructions[0];
    expect(red.data[3]).toBe(1); expect(red.data[1]).toBe(0);
    const flat = (await planRcTrade(mkCtx(new Map([[cfgAddr.toBase58(), rcCfgBuf()]])), { owner, account, cfgAddress: cfgAddr, buys: true, qty: 1n })).instructions[0];
    expect(flat.keys).toHaveLength(12);
  });
  it("refuses before any wallet prompt when the receivers are not set up, or the size is zero", async () => {
    await expect(planRcTrade(mkCtx(new Map([[cfgAddr.toBase58(), rcCfgBuf(false)]])), { owner, account, cfgAddress: cfgAddr, buys: true, qty: 1n })).rejects.toThrow(/receivers are not set up/);
    await expect(planRcTrade(mkCtx(new Map([[cfgAddr.toBase58(), rcCfgBuf()]])), { owner, account, cfgAddress: cfgAddr, buys: true, qty: 0n })).rejects.toThrow(/> 0/);
  });
  it("cfg size is the v8b 552", () => { expect(RC_CFG_SIZE).toBe(552); expect(RC.RC_CFG_SIZE).toBe(552); });
});

describe("RC v8 exit (risk-exit buildFullExit / buildExit)", () => {
  const owner = k(), account = holder;
  const ix = new TransactionInstruction({ programId: P.rcProg, keys: [], data: Buffer.from([1]) });
  it("full close passes the receivers, the RC PDA and the holder's top-up accounts; the plan carries the client's instructions", async () => {
    exitSpy.mockResolvedValueOnce({ steps: [{ op: "trade", buys: false, qty: 1n, closeAll: true, ec: 0 }], ixs: [ix], desc: ["x"], ec: 0 });
    const ctx = mkCtx(new Map([[cfgAddr.toBase58(), rcCfgBuf()]]));
    const plan = await planRcExit(ctx, { owner, account, cfgAddress: cfgAddr });
    const [kind, , a] = exitSpy.mock.calls.at(-1)!;
    expect(kind).toBe("full");
    expect(a).toMatchObject({ program: P.rcProg, cfg: cfgAddr, market: P.market, lpPortfolio: P.lp, rxLong: P.rxL, rxShort: P.rxS, holderPortfolio: account, holderOwner: owner });
    expect(a.rcPda.equals(RC.deriveRcPda(P.rcProg, cfgAddr)[0])).toBe(true);
    expect(a.topUp.sourceToken.toBase58()).toBeTruthy(); expect(a.topUp.vault.mint.equals(P.mint)).toBe(true);
    expect(plan.instructions).toEqual([ix]); expect(plan.exitCase).toBe(0);
  });
  it("without top-up accounts, a partial qty uses buildExit, and an empty route says there is nothing to close", async () => {
    exitSpy.mockResolvedValueOnce({ steps: [], ixs: [ix], desc: [], ec: 9 });
    const ctx = mkCtx(new Map([[cfgAddr.toBase58(), rcCfgBuf()]]));
    await planRcExit(ctx, { owner, account, cfgAddress: cfgAddr, qty: 5n, topUp: false });
    const [kind, , a, q] = exitSpy.mock.calls.at(-1)!;
    expect(kind).toBe("part"); expect(a.topUp).toBeUndefined(); expect(q).toBe(5n);
    exitSpy.mockResolvedValueOnce({ steps: [], ixs: [], desc: [], ec: 9 });
    await expect(planRcExit(ctx, { owner, account, cfgAddress: cfgAddr })).rejects.toThrow(/no position to close/);
  });
});

describe("TakerRec v2 raw basis", () => {
  const m = { oiLong: 50n, oiShort: 100n, rawBasisLong: 100n, rawBasisShort: 100n };
  it("converts a version-2 record to effective units with effCeil (an ADL'd long side), takes a version-1 record as is", () => {
    expect(recSigned({ isLong: true, version: 2, mag: 11n }, m)).toBe(RC.effCeil(11n, 50n, 100n)); // ceil(11 * 50 / 100) = 6
    expect(recSigned({ isLong: true, version: 2, mag: 11n }, m)).toBe(6n);
    expect(recSigned({ isLong: false, version: 2, mag: 11n }, m)).toBe(-11n);
    expect(recSigned({ isLong: true, version: 1, mag: 11n }, m)).toBe(11n);
  });
});
