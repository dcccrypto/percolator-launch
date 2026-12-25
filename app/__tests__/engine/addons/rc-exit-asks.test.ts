// @vitest-environment node
/**
 * Closing never ends a market for everybody unless the user said so. Real exit builder on real account bytes: the price is older than the market allows, and the builder's only
 * way out is Core's StartWindDown, which anybody may send and nobody can take back.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Keypair, PublicKey, type Connection, type TransactionInstruction } from "@solana/web3.js";
import { deploymentFromManifest, parseMarket } from "@percolator/lean";
import { LeanAdapter } from "@/lib/engine/lean";
import { closeRcPositionFlow, planRcExit, RC_CFG_SIZE, ENDS_MARKET_LINE, EndsMarketError } from "@/lib/engine/addons/views/rc";
import type { AddonsContext, AddonFlowDeps } from "@/lib/engine/addons/context";
import { FixtureConnection, loadFixture } from "../helpers/fixture-connection";

const k = () => Keypair.generate().publicKey;
const deployment = deploymentFromManifest(JSON.parse(readFileSync(join(__dirname, "..", "fixtures", "manifest.public.json"), "utf8")));
const fx = loadFixture("opened"), core = deployment.programs.percolator, START_WIND_DOWN = 14;

/** `later`: the age of the price once the first plan has been made (a price came in) */
async function setup(ageSlots: bigint, later = ageSlots) {
  let reads = 0;
  const fc = new FixtureConnection(fx), rcProg = k(), cfgAddr = k();
  const row = (await new LeanAdapter(fc.asConnection(), deployment).client.findPortfolios()).find((r) => r.data.legs.some((l) => l.rawBasis > 0n))!;
  const market = row.data.legs.find((l) => l.rawBasis > 0n)!.market, m = parseMarket(Buffer.from((await fc.getAccountInfo(market))!.data));
  const cfg = Buffer.alloc(RC_CFG_SIZE); cfg.writeUInt32LE(0x43524c50, 0); cfg[7] = 6;
  [core, deployment.dex, market, row.address].forEach((x, i) => x.toBuffer().copy(cfg, 8 + 32 * i)); k().toBuffer().copy(cfg, 464); k().toBuffer().copy(cfg, 504);
  const get = async (key: PublicKey) => (key.equals(cfgAddr) ? { data: cfg, lamports: 1, owner: rcProg, executable: false, rentEpoch: 0 } : fc.getAccountInfo(key));
  const conn = { getAccountInfo: get, getMultipleAccountsInfo: (ks: PublicKey[]) => Promise.all(ks.map(get)), getSlot: async () => Number(m.lastOracleSlot + (reads++ ? later : ageSlots)) } as unknown as Connection;
  const lean = new LeanAdapter(conn, deployment); lean.rememberAccount(row.data.owner, row.address);
  const ctx = { conn, lean, dep: { risk: { program: rcProg }, feedRelay: null } } as unknown as AddonsContext, sent: TransactionInstruction[][] = [];
  const d = { ctx, wallet: { publicKey: row.data.owner }, sleep: async () => {}, sender: async (a: { plan: { instructions: TransactionInstruction[] } }) => { sent.push(a.plan.instructions); return "sig"; } } as unknown as AddonFlowDeps;
  return { d, ctx, cfgAddr, sent, m, plan: { owner: row.data.owner, account: row.address, cfgAddress: cfgAddr } };
}
const ends = (ixs: TransactionInstruction[]) => ixs.some((i) => i.programId.equals(core) && i.data[0] === START_WIND_DOWN);

describe("a close on a price that is too old", () => {
  it("sends nothing and says what the choice is", async () => {
    const s = await setup(1_000_000n);
    await expect(closeRcPositionFlow(s.d, { cfgAddress: s.cfgAddr })).rejects.toThrow(ENDS_MARKET_LINE);
    expect(s.sent).toEqual([]);
    await expect(planRcExit(s.ctx, s.plan)).rejects.toBeInstanceOf(EndsMarketError);
  });
  it("ends the market once the user said yes, and only then", async () => {
    const s = await setup(1_000_000n);
    await closeRcPositionFlow(s.d, { cfgAddress: s.cfgAddr, endMarket: true });
    expect(s.sent).toHaveLength(1); expect(ends(s.sent[0]!)).toBe(true);
  });
  it("tries once more before it asks: a price that has come in by then is a plain close", async () => {
    const s = await setup(1_000_000n, 0n);
    await closeRcPositionFlow(s.d, { cfgAddress: s.cfgAddr });
    expect(s.sent).toHaveLength(1); expect(ends(s.sent[0]!)).toBe(false);
  });
  it("a price of exactly the greatest age allowed is a plain close", async () => {
    const s = await setup(0n); const t = await setup(s.m.maxStaleness);
    const p = await planRcExit(t.ctx, t.plan);
    expect(p.instructions.length).toBeGreaterThan(0); expect(ends(p.instructions)).toBe(false);
  });
  it("asks also when the network refuses the scan for the price update (that must not hide the way out), and says that the update failed", async () => {
    const s = await setup(1_000_000n); (s.ctx.dep as { feedRelay: unknown }).feedRelay = k();
    (s.ctx.conn as unknown as { getProgramAccounts: unknown }).getProgramAccounts = async () => { throw new Error("429 : Too many requests"); };
    await expect(closeRcPositionFlow(s.d, { cfgAddress: s.cfgAddr })).rejects.toMatchObject({ name: "EndsMarketError", updateFailed: true }); expect(s.sent).toEqual([]);
    const t = await setup(1_000_000n); await expect(closeRcPositionFlow(t.d, { cfgAddress: t.cfgAddr })).rejects.toMatchObject({ name: "EndsMarketError", updateFailed: false });
  });
});
