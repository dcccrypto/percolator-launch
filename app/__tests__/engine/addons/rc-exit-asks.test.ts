// @vitest-environment node
/** Closing never ends a market for everybody unless the user said so, and goes on until what was asked is closed. */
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
import { closeRcPositionFlow, planRcExit, EndsMarketError, ENDS_MARKET_LINE } from "@/lib/engine/addons/views/rc";

const k = () => Keypair.generate().publicKey;
const P = { percolator: k(), dex: k(), market: k(), lp: k(), rcProg: k(), relay: k() }, cfg = k(), owner = k(), account = k(), relay = relayOf(P.relay, P.market);
const ix = (n: number) => new TransactionInstruction({ programId: P.rcProg, keys: [], data: Buffer.from([n]) });
const TRADE = 1, END = 7, CRANK = 3;
const order = (n: number, rest = 0n) => ({ steps: [{ op: "trade" }], ixs: [ix(n)], desc: [], rest });
const ending = { steps: [{ op: "windDown", market: P.market }, { op: "clear" }], ixs: [ix(END)], desc: [], rest: 0n };

let leg = 0n, shown: bigint[] = [], sent: number[] = [];
/** `onSend`: what a transaction does to the position */
function deps(onSend: (n: number) => void = () => { leg = 0n; }): AddonFlowDeps {
  const conn = {
    getAccountInfo: async (a: PublicKey) => (a.equals(cfg) ? { data: rcCfgBytes({ ...P, lpPortfolio: P.lp }), owner: P.rcProg }
      : a.equals(P.market) ? { data: marketBytes({ marketId: 1n, dex: P.dex, oracleAuth: relay.oracleAuth }), owner: P.percolator }
      : a.equals(account) ? { data: portfolioBytes({ dex: P.dex, owner, places: [{ market: P.market, marketId: 1n, side: 1, rawBasis: shown.shift() ?? leg }] }), owner: P.percolator } : null),
    getProgramAccounts: relay.list,
  };
  const lean = { deployment: { programs: { percolator: P.percolator }, dex: P.dex }, accountHint: () => null, findAccount: async () => ({ address: account }), isTransientError: () => false, explainError: () => "x" };
  return {
    ctx: { conn, lean, dep: { feedRelay: P.relay, risk: { program: P.rcProg } } } as unknown as AddonsContext, wallet: { publicKey: owner }, sleep: async () => {},
    sender: async (a: { plan: { instructions: TransactionInstruction[] } }) => { const n = a.plan.instructions[0]!.data[0]!; sent.push(n); onSend(n); return `sig${sent.length}`; },
  } as unknown as AddonFlowDeps;
}
beforeEach(() => { forgetScans(); exitSpy.mockReset(); leg = 100n; shown = []; sent = []; });

describe("a close that could only end the market", () => {
  it("is not sent: one price update is tried, then the user is asked", async () => {
    exitSpy.mockResolvedValue(ending);
    await expect(closeRcPositionFlow(deps(() => {}), { cfgAddress: cfg })).rejects.toThrow(ENDS_MARKET_LINE);
    expect(sent).not.toContain(END);
    expect(sent.filter((n) => n === CRANK).length).toBeLessThanOrEqual(1);
    expect(exitSpy).toHaveBeenCalledTimes(2);
  });
  it("goes as a plain close when the price update came through", async () => {
    exitSpy.mockResolvedValueOnce(ending).mockResolvedValue(order(TRADE));
    await closeRcPositionFlow(deps(), { cfgAddress: cfg });
    expect(sent.at(-1)).toBe(TRADE); expect(sent).not.toContain(END);
  });
  it("is sent once the user said yes", async () => {
    exitSpy.mockResolvedValue(ending);
    await closeRcPositionFlow(deps(), { cfgAddress: cfg, endMarket: true });
    expect(sent).toEqual([END]);
  });
  it("no other caller of the plan gets it either", async () => {
    exitSpy.mockResolvedValue({ ...ending, steps: [{ op: "windDown", market: k() }, { op: "trade" }] });
    await expect(planRcExit(deps().ctx, { owner, account, cfgAddress: cfg })).rejects.toBeInstanceOf(EndsMarketError);
  });
});

describe("the price update before the question", () => {
  it("a scan the network refuses does not hide the question, which then says that the update failed", async () => {
    exitSpy.mockResolvedValue(ending);
    const d = deps(() => {}); (d.ctx.conn as unknown as { getProgramAccounts: unknown }).getProgramAccounts = async () => { throw new Error("429 : Too many requests"); };
    await expect(closeRcPositionFlow(d, { cfgAddress: cfg })).rejects.toMatchObject({ name: "EndsMarketError", updateFailed: true }); expect(sent).toEqual([]);
  });
  it("a market without a price feed to press has no failed update", async () => {
    exitSpy.mockResolvedValue(ending);
    const d = deps(() => {}); (d.ctx.conn as unknown as { getProgramAccounts: unknown }).getProgramAccounts = async () => [];
    await expect(closeRcPositionFlow(d, { cfgAddress: cfg })).rejects.toMatchObject({ name: "EndsMarketError", updateFailed: false, partClosed: false });
  });
});

describe("a close that leaves a rest", () => {
  it("goes on with a second order, built only after the node shows the first fill", async () => {
    exitSpy.mockResolvedValueOnce(order(TRADE, 40n)).mockResolvedValue(order(2));
    // before the press, then a node that still shows the old position twice
    const d = deps((n) => { if (n === TRADE) { leg = 40n; shown = [100n, 100n]; } else leg = 0n; });
    const r = await closeRcPositionFlow(d, { cfgAddress: cfg });
    expect(sent).toEqual([TRADE, 2]); expect(r.signature).toBe("sig2"); expect(shown).toEqual([]);
  });
  it("sends nothing more while the node never shows the first fill", async () => {
    exitSpy.mockResolvedValue(order(TRADE, 40n));
    await expect(closeRcPositionFlow(deps(() => {}), { cfgAddress: cfg })).rejects.toThrow(/Part of your position is closed\. Press Close again/);
    expect(sent).toEqual([TRADE]);
  });
  it("says that a part is closed when the rest could only leave by ending the market, and does not end it", async () => {
    exitSpy.mockResolvedValueOnce(order(TRADE, 40n)).mockResolvedValue(ending);
    const e = await closeRcPositionFlow(deps(() => { leg = 40n; }), { cfgAddress: cfg }).catch((x) => x);
    expect(e).toBeInstanceOf(EndsMarketError); expect(e.message).toMatch(/^Part of your position is closed\./); expect(e.partClosed).toBe(true);
    expect(sent).toEqual([TRADE]);
  });
});
