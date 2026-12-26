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
  return { ...o, companions: { ...o.companions, riskExit: { ...o.companions.riskExit, buildExit: (...a: unknown[]) => exitSpy("exit", ...a) } } };
});
import { LeanAdapter } from "@/lib/engine/lean";
import { closeRcPositionFlow, __clearCfgShapesForTest } from "@/lib/engine/addons/views/rc";
import type { AddonsContext, AddonFlowDeps } from "@/lib/engine/addons/context";
import { rcCfgBytes, portfolioBytes, marketBytes } from "./rc-bytes";

const k = () => Keypair.generate().publicKey;
// the public manifest was written before the rewrite: this SDK only needs to be told the rule set
const deployment = deploymentFromManifest({ ...JSON.parse(readFileSync(join(__dirname, "..", "fixtures", "manifest.public.json"), "utf8")), coreRules: "rewrite-v1", propAmm: Keypair.generate().publicKey.toBase58() });
const rcProg = k(), cfgAddr = k(), mkt = k(), lp = k(), owner = k(), account = k();
const { percolator } = deployment.programs, dex = deployment.dex;
const accts = new Map<string, { data: Buffer; owner: PublicKey }>([
  [cfgAddr.toBase58(), { data: rcCfgBytes({ percolator, dex, market: mkt, lpPortfolio: lp }), owner: rcProg }],
  [account.toBase58(), { data: portfolioBytes({ dex, owner, places: [{ market: mkt, marketId: 1n }] }), owner: percolator }],
  [mkt.toBase58(), { data: marketBytes({ marketId: 1n }), owner: percolator }],
  [lp.toBase58(), { data: portfolioBytes({ dex, owner: k() }), owner: percolator }],
]);
beforeEach(() => { __clearCfgShapesForTest(); exitSpy.mockReset(); });

describe("closeRcPositionFlow", () => {
  it("the first plan builds over the press's batch (one batched request, the cfg and portfolio not read again); a re-plan after a transient refusal builds over the live connection", async () => {
    const calls: string[] = [];
    const lookup = async (key: PublicKey) => { const e = accts.get(key.toBase58()); return e ? { ...e, lamports: 1, executable: false, rentEpoch: 0 } : null; };
    const conn = { getAccountInfo: async (x: PublicKey) => { calls.push("gai"); return lookup(x); }, getMultipleAccountsInfo: async (ks: PublicKey[]) => { calls.push("gma"); return Promise.all(ks.map(lookup)); }, getSlot: async () => { calls.push("slot"); return 1; } } as unknown as Connection;
    const lean = new LeanAdapter(conn, deployment);
    lean.rememberAccount(owner, account);
    const ctx = { conn, lean, dep: { risk: { program: rcProg }, feedRelay: null } } as unknown as AddonsContext;
    const ix = new TransactionInstruction({ programId: rcProg, keys: [], data: Buffer.from([1]) });
    exitSpy.mockResolvedValue({ steps: [{ op: "trade", buys: false, qty: 1n, closeAll: true, ec: 0 }], ixs: [ix], desc: ["x"], rest: 0n });
    let sends = 0;
    const sender = vi.fn(async () => { if (sends++ === 0) throw new Error("custom program error: 0x7e"); return "sig"; }); // 126: transient
    const d = { ctx, wallet: { publicKey: owner }, sender, sleep: async () => {} } as unknown as AddonFlowDeps;
    const r = await closeRcPositionFlow(d, { cfgAddress: cfgAddr, told: true });
    expect(r.signature).toBe("sig");
    expect(exitSpy).toHaveBeenCalledTimes(2);
    const [c1, c2] = [exitSpy.mock.calls[0][1], exitSpy.mock.calls[1][1]];
    expect(c1).not.toBe(conn);  // first plan: the batch's connection
    expect(c2).toBe(conn);      // re-plan: live
    for (const c of sender.mock.calls as unknown as { connection: unknown }[][]) expect(c[0].connection).toBe(conn); // sending is over the original connection, never the batch's
    // before the first plan: the cold press made 2 batched requests (cfg+account+record+slot, then market+LP) and nothing was read one by one
    const beforeFirstPlan = calls.slice(0, calls.indexOf("gai") === -1 ? calls.length : calls.indexOf("gai"));
    expect(beforeFirstPlan.filter((x) => x === "gma").length).toBe(2);
  });
});
