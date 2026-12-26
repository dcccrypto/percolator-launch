/** The press: what it stops, and when (lib/engine/press.ts), and that no flow sends a second time onto a position that is not the one that was seen. */
import { describe, it, expect, vi } from "vitest";
import { Keypair, Transaction } from "@solana/web3.js";
import { makePress, type Screen } from "@/lib/engine/press";
import { isNotBroadcast } from "@/lib/tx";

const screen = (over: Partial<Screen> = {}): Screen => ({ wallet: "A", page: "/trade/x", here: true, market: "m1", ...over });
const at = (start = screen()) => { let now = start; return { read: () => now, go: (o: Partial<Screen>) => { now = { ...now, ...o }; } }; };
const owner = Keypair.generate().publicKey;

describe("a press is bound to what was on screen", () => {
  it.each([[{ wallet: "B" }, /switched wallets/], [{ wallet: null }, /switched wallets/], [{ page: "/portfolio" }, /left the page/], [{ here: false }, /left the page/], [{ market: "m2" }, /another market/]] as const)("%o: the wallet does not open", async (change, words) => {
    const s = at(), p = makePress(s.read), sign = vi.fn(async (t: Transaction) => t), sendOwn = vi.fn(async () => new Uint8Array(64)), many = vi.fn(async (t: Transaction[]) => t);
    const d = p.deps({ publicKey: null, signTransaction: sign, signAndSendTransaction: sendOwn, signAllTransactions: many }, owner);
    s.go(change);
    for (const call of [() => d.wallet.signTransaction(new Transaction()), () => d.wallet.signAndSendTransaction(), () => d.wallet.signAllTransactions([])]) await expect(call()).rejects.toThrow(words);
    expect([sign, sendOwn, many].map((f) => f.mock.calls.length)).toEqual([0, 0, 0]);
    expect(d.stopped()).toBe(true);
  });
  it("a change while the wallet is open: what was signed is not handed on to be sent", async () => {
    const s = at(), p = makePress(s.read);
    const d = p.deps({ signTransaction: async (t: Transaction) => { s.go({ wallet: "B" }); return t; } }, owner);
    const e = await d.wallet.signTransaction(new Transaction()).then(() => null, (x: Error) => x);
    expect(e?.message).toBe("You switched wallets after you pressed. Nothing more was sent.");
    expect(isNotBroadcast(e)).toBe(true);
  });
  it("a market that is not known for a moment is not a change", () => { const s = at(), p = makePress(s.read); s.go({ market: null }); expect(p.changed()).toBeNull(); });
  it("says what became of the position", () => {
    const p = makePress(at().read, 100n);
    expect(() => p.holds(100n)).not.toThrow();
    expect(() => p.holds(101n)).not.toThrow(); // the rounding of a deleveraged side
    expect(() => p.holds(50n)).toThrow(/it is smaller now/);
    expect(() => p.holds(150n)).toThrow(/it is larger now/);
    expect(() => p.holds(0n)).toThrow(/it is closed now/);
    expect(() => p.holds(-100n)).toThrow(/other side/);
  });
});

describe("rcTradeFlow: a press on a position", () => {
  const world = (start: bigint) => {
    let signed = start;
    const plan = vi.fn(async () => ({ label: "x", instructions: [], signers: [] }));
    const ctx = {
      conn: { getMultipleAccountsInfo: async (k: unknown[]) => k.map(() => null), getAccountInfo: async () => null },
      dep: { risk: { program: Keypair.generate().publicKey } },
      lean: { findAccount: async () => ({ address: Keypair.generate().publicKey }), isTransientError: (c: number | null) => c === 1, explainError: String, deployment: { programs: {} } },
    } as never;
    const read = async () => ({ input: { taker: { signed, recSigned: signed }, cfg: { market: Keypair.generate().publicKey } }, marketAddress: Keypair.generate().publicKey }) as never;
    const trade = { cfgAddress: Keypair.generate().publicKey, buys: false, qty: 50n, reduceOnly: true, limitPx: 1n, relayCfg: null };
    return { ctx, read, plan, trade, becomes: (v: bigint) => { signed = v; } };
  };
  it("the position was reduced elsewhere before the FIRST send: nothing is planned or sent", async () => {
    const { rcTradeFlow } = await import("@/lib/engine/addons/views/rc");
    const w = world(50n), press = makePress(at().read, 100n), sender = vi.fn(async () => "sig");
    await expect(rcTradeFlow({ ctx: w.ctx, wallet: { publicKey: owner }, press, sender, sleep: async () => {} }, w.trade, { read: w.read, plan: w.plan })).rejects.toThrow(/it is smaller now/);
    expect([w.plan.mock.calls.length, sender.mock.calls.length]).toEqual([0, 0]);
  });
  it("a refused price, and the position was reduced elsewhere meanwhile: nothing more is sent", async () => {
    const { rcTradeFlow } = await import("@/lib/engine/addons/views/rc");
    const w = world(100n), press = makePress(at().read, 100n);
    const sender = vi.fn(async () => { w.becomes(50n); throw new Error("custom program error: 0x1"); });
    await expect(rcTradeFlow({ ctx: w.ctx, wallet: { publicKey: owner }, press, sender, sleep: async () => {} }, w.trade, { read: w.read, plan: w.plan })).rejects.toThrow(/it is smaller now/);
    expect(sender).toHaveBeenCalledTimes(1);
  });
});

describe("a press that only makes a position smaller", () => {
  it("still goes out from the next page, with the same wallet; never with another", () => {
    const s = at(), p = makePress(s.read, 100n, true);
    s.go({ here: false, page: "/portfolio", market: null });
    expect(p.changed()).toBeNull();
    s.go({ wallet: "B" });
    expect(p.changed()).toMatch(/switched wallets/);
  });
});
