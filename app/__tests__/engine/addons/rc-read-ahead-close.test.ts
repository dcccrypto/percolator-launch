// @vitest-environment node
/** ux-speed-1223: closeRcPositionFlow batches its reads (first plan) and re-reads afresh on a re-plan. */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Keypair, PublicKey, TransactionInstruction, type Connection } from "@solana/web3.js";
import { deploymentFromManifest } from "@percolator/lean";

const exitSpy = vi.fn();
vi.mock("@percolator/lean", async (orig) => {
  const o = await orig<typeof import("@percolator/lean")>();
  return { ...o, companions: { ...o.companions, riskExit: { ...o.companions.riskExit, buildFullExit: (...a: unknown[]) => exitSpy("full", ...a), buildExit: (...a: unknown[]) => exitSpy("part", ...a) } } };
});
import { LeanAdapter } from "@/lib/engine/lean";
import { closeRcPositionFlow, RC_CFG_SIZE, __clearCfgShapesForTest } from "@/lib/engine/addons/views/rc";
import type { AddonsContext, AddonFlowDeps } from "@/lib/engine/addons/context";
import { marketBytes, portfolioBytes, testRun, SHORT } from "../helpers/close-chain";
import { FixtureConnection, loadFixture } from "../helpers/fixture-connection";

const k = () => Keypair.generate().publicKey;
const deployment = deploymentFromManifest(JSON.parse(readFileSync(join(__dirname, "..", "fixtures", "manifest.public.json"), "utf8")));
const fx = loadFixture("opened");
const rcProg = k(), cfgAddr = k(), mkt = k(), lp = k(), rxL = k(), rxS = k();
const cfg = () => { const b = Buffer.alloc(RC_CFG_SIZE); b.writeUInt32LE(0x43524c50, 0); b[7] = 6; deployment.programs.percolator.toBuffer().copy(b, 8); deployment.dex.toBuffer().copy(b, 40); mkt.toBuffer().copy(b, 72); lp.toBuffer().copy(b, 104); rxL.toBuffer().copy(b, 464); rxS.toBuffer().copy(b, 504); return b; };
beforeEach(() => { __clearCfgShapesForTest(); exitSpy.mockReset(); });

describe("closeRcPositionFlow", () => {
  it("the first plan builds over the press's batch (one batched request, the cfg and portfolio not read again); a re-plan after a transient refusal builds over the live connection", async () => {
    const fc = new FixtureConnection(fx), calls: string[] = [];
    const of = (data: Buffer) => ({ data, lamports: 1, owner: deployment.programs.percolator, executable: false, rentEpoch: 0 });
    const lookup = async (key: PublicKey) => key.equals(cfgAddr) ? { data: cfg(), lamports: 1, owner: rcProg, executable: false, rentEpoch: 0 } : key.equals(mkt) ? of(marketBytes({ dex: deployment.dex })) : key.equals(lp) ? of(portfolioBytes({ dex: deployment.dex, owner: k(), market: mkt, side: SHORT, raw: 5n })) : fc.getAccountInfo(key);
    const conn = { getAccountInfo: async (x: PublicKey) => { calls.push("gai"); return lookup(x); }, getMultipleAccountsInfo: async (ks: PublicKey[]) => { calls.push("gma"); return Promise.all(ks.map(lookup)); }, getSlot: async () => { calls.push("slot"); return 1; }, simulateTransaction: async () => testRun(null, (await fc.getAccountInfo(row.address))!.data as Buffer) } as unknown as Connection;
    const lean = new LeanAdapter(conn, deployment);
    const row = (await new LeanAdapter(new FixtureConnection(fx).asConnection(), deployment).client.findPortfolios())[0];
    lean.rememberAccount(row.data.owner, row.address);
    const ctx = { conn, lean, dep: { risk: { program: rcProg }, feedRelay: null } } as unknown as AddonsContext;
    const ix = new TransactionInstruction({ programId: rcProg, keys: [], data: Buffer.from([1]) });
    exitSpy.mockResolvedValue({ steps: [{ op: "trade", buys: false, qty: 1n, closeAll: true, ec: 0 }], ixs: [ix], desc: ["x"], ec: 0 });
    let sends = 0;
    const sender = vi.fn(async () => { if (sends++ === 0) throw new Error("custom program error: 0x7e"); return "sig"; }); // 126: transient
    const d = { ctx, wallet: { publicKey: row.data.owner }, sender, sleep: async () => {} } as unknown as AddonFlowDeps;
    const r = await closeRcPositionFlow(d, { cfgAddress: cfgAddr });
    expect(r.signature).toBe("sig");
    expect(exitSpy).toHaveBeenCalledTimes(2);
    const [c1, c2] = [exitSpy.mock.calls[0][1], exitSpy.mock.calls[1][1]];
    expect(c1).not.toBe(conn);  // first plan: the batch's connection
    expect(c2).toBe(conn);      // re-plan: live
    for (const c of sender.mock.calls as unknown as { connection: unknown }[][]) expect(c[0].connection).toBe(conn); // sending is over the original connection, never the batch's
    // before the first plan: the cold press made 2 batched requests (cfg+account+record+slot, then market+LP+receivers) and nothing was read one by one
    const beforeFirstPlan = calls.slice(0, calls.indexOf("gai") === -1 ? calls.length : calls.indexOf("gai"));
    expect(beforeFirstPlan.filter((x) => x === "gma").length).toBe(2);
  });
});
