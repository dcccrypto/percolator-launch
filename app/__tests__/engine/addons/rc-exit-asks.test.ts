// @vitest-environment node
/** Closing never ends a market for everybody. */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { rcCfgBytes, portfolioBytes, marketBytes, relayOf } from "./rc-bytes";
import type { AddonsContext, AddonFlowDeps } from "@/lib/engine/addons/context";

const exitSpy = vi.fn();
vi.mock("@percolator/lean", async (orig) => {
  const o = await orig<typeof import("@percolator/lean")>();
  return { ...o, companions: { ...o.companions, riskExit: { ...o.companions.riskExit, buildExit: (...a: unknown[]) => exitSpy(...a) } } };
});
import { forgetScans } from "@/lib/engine/scan";
import { planRcExit, NoPriceError } from "@/lib/engine/addons/views/rc";

const k = () => Keypair.generate().publicKey;
const P = { percolator: k(), dex: k(), market: k(), lp: k(), rcProg: k(), relay: k() }, cfg = k(), owner = k(), account = k(), relay = relayOf(P.relay, P.market);
const END = 7;
const ix = (n: number) => new TransactionInstruction({ programId: P.rcProg, keys: [], data: Buffer.from([n]) });
const ending = { steps: [{ op: "windDown", market: P.market }, { op: "clear" }], ixs: [ix(END)], desc: [], rest: 0n };

function deps(): AddonFlowDeps {
  const conn = {
    getAccountInfo: async (a: PublicKey) => (a.equals(cfg) ? { data: rcCfgBytes({ ...P, lpPortfolio: P.lp }), owner: P.rcProg }
      : a.equals(P.market) ? { data: marketBytes({ marketId: 1n, dex: P.dex, oracleAuth: relay.oracleAuth }), owner: P.percolator }
      : a.equals(account) ? { data: portfolioBytes({ dex: P.dex, owner, places: [{ market: P.market, marketId: 1n, side: 1, rawBasis: 100n }] }), owner: P.percolator } : null),
    getMultipleAccountsInfo: async (ks: PublicKey[]) => Promise.all(ks.map((k) => conn.getAccountInfo(k))),
    getProgramAccounts: relay.list, getSlot: async () => 0,
  };
  const lean = { deployment: { programs: { percolator: P.percolator }, dex: P.dex }, isTransientError: () => false, explainError: () => "x" };
  return { ctx: { conn, lean, dep: { feedRelay: P.relay, risk: { program: P.rcProg } } } as unknown as AddonsContext } as unknown as AddonFlowDeps;
}
beforeEach(() => { forgetScans(); exitSpy.mockReset(); });

describe("a close that the client would only do by ending the market", () => {
  it("is not planned: the user is told to wait; it is only with the holder's agreement to end the market", async () => {
    exitSpy.mockResolvedValue(ending);
    await expect(planRcExit(deps().ctx, { owner, account, cfgAddress: cfg })).rejects.toBeInstanceOf(NoPriceError);
    const agreed = await planRcExit(deps().ctx, { owner, account, cfgAddress: cfg, mayEnd: true });
    expect(agreed.steps.map((x) => x.op)).toContain("windDown");
  });
  it("another market's end inside the plan, and the client's words that offer one, are not handed out either", async () => {
    exitSpy.mockResolvedValue({ ...ending, steps: [{ op: "windDown", market: k() }, { op: "trade" }] });
    await expect(planRcExit(deps().ctx, { owner, account, cfgAddress: cfg })).rejects.toBeInstanceOf(NoPriceError);
    exitSpy.mockRejectedValue(new Error("this position was not opened against the pool, so Core closes it only while all your other positions have a young price. Too old: market X. Wait for a price there, or wind that market down first"));
    await expect(planRcExit(deps().ctx, { owner, account, cfgAddress: cfg })).rejects.toThrow(/^Another market you hold a position on has no fresh price/);
  });
  it("a scan the network refuses does not hide that", async () => {
    exitSpy.mockResolvedValue(ending);
    const d = deps(); (d.ctx.conn as unknown as { getProgramAccounts: unknown }).getProgramAccounts = async () => { throw new Error("429 : Too many requests"); };
    await expect(planRcExit(d.ctx, { owner, account, cfgAddress: cfg })).rejects.toBeInstanceOf(NoPriceError);
  });
});
