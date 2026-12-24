// @vitest-environment node
/** Flow logic against an in-memory adapter: fill loops, one-prompt first deposit, transient retry, refusal decoding, stall guards. */
import { describe, it, expect, vi } from "vitest";
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import type { EngineAccount, EngineAdapter, EnginePlan, EnginePosition, Side } from "@/lib/engine/types";
import { type FlowDeps, CLOSE_NOT_SHOWN, closeAccountFlow, closeFlow, partlyFilled, depositFlow, openFlow, sizeForNotional, withdrawFlow } from "@/lib/engine/flows";
import { EngineRefusal, errorCodeOf, sendWithRetry } from "@/lib/engine/send";
import { sharedRead } from "@/lib/engine/poll";

const OWNER = Keypair.generate().publicKey, TOKEN = Keypair.generate().publicKey;
const ix = (tag: string) => new TransactionInstruction({ programId: PublicKey.default, keys: [], data: Buffer.from(tag) });

/** a minimal exchange: one market "M" (mark $100), fills clamped to `maxFill` per tx, positions in POS_SCALE units */
class FakeAdapter implements Partial<EngineAdapter> {
  kind = "lean" as const; capabilities = {} as never;
  acct: EngineAccount | null = null; maxFill = 4_000_000n; stall = false; flatPnl = false;
  plans: string[] = [];
  private pos(side: Side, size: bigint): EnginePosition { return { marketId: "M", symbol: "M", side, size, rawSize: size, closeSize: size, notional: size * 100n, unsettledPnl: 0n, bookedPnl: 0n, pnl: 0n, maintenanceMargin: 0n }; }
  async findAccount() { return this.acct; }
  async getAccount() { return this.acct; }
  async quoteTokenAccount() { return TOKEN; }
  async planCreateAccount(): Promise<EnginePlan> { const k = Keypair.generate(); return { label: "create", instructions: [ix("create")], signers: [k], created: k.publicKey }; }
  async planDeposit(a: { account: PublicKey; amount: bigint }): Promise<EnginePlan> { this.deposit = a.amount; this.depositTarget = a.account; return { label: "deposit", instructions: [ix("deposit")], signers: [] }; }
  deposit = 0n; depositTarget: PublicKey | null = null; remembered: [PublicKey, PublicKey][] = [];
  rememberAccount(o: PublicKey, a: PublicKey) { this.remembered.push([o, a]); }
  async planOpen(a: { side: Side; size: bigint }): Promise<EnginePlan> {
    this.plans.push(`open ${a.side} ${a.size}`);
    const fill = this.stall ? 0n : a.size > this.maxFill ? this.maxFill : a.size;
    return { label: "open", instructions: [ix(`open:${fill}:${a.side}`)], signers: [] };
  }
  closeSizes: (bigint | undefined)[] = [];
  async planClose(a?: { size?: bigint }): Promise<EnginePlan> { this.closeSizes.push(a?.size); this.plans.push("close"); return { label: "close", instructions: [ix("close")], signers: [] }; }
  async planRealizeFlat(): Promise<EnginePlan | null> { return this.flatPnl ? { label: "settle", instructions: [ix("settle")], signers: [] } : null; }
  async planWithdraw(a: { amount?: bigint }): Promise<EnginePlan> { return { label: "withdraw", instructions: [ix(`withdraw:${a.amount ?? "all"}`)], signers: [] }; }
  async planCloseAccount(): Promise<EnginePlan> { return { label: "close account", instructions: [ix("closeacct")], signers: [] }; }
  isTransientError(c: number | null) { return c === 126; }
  describeError(c: number) { return `err${c}`; }
  explainError(e: unknown) { return `explained ${errorCodeOf(e)}`; }
  /** apply a landed tx's effect to the in-memory chain */
  land(tag: string) {
    const [op, a, b] = tag.split(":");
    if (op === "create") this.acct = { address: Keypair.generate().publicKey, owner: OWNER, capital: 0n, lockedMargin: 0n, equity: 0n, totalMaintenanceMargin: 0n, totalInitialMargin: 0n, positions: [] };
    if (op === "deposit" && this.acct) this.acct.capital += this.deposit;
    if (op === "open" && this.acct) {
      const cur = this.acct.positions[0], dir = b === "long" ? 1n : -1n, n = BigInt(a);
      const signed = (cur ? (cur.side === "long" ? cur.size : -cur.size) : 0n) + dir * n;
      this.acct.positions = signed === 0n ? [] : [this.pos(signed > 0n ? "long" : "short", signed > 0n ? signed : -signed)];
    }
    if (op === "close" && this.acct) this.acct.positions = [];
    if (op === "withdraw" && this.acct) this.acct.capital = 0n;
  }
}
const deps = (f: FakeAdapter, failures: { code: number; times: number }[] = []) => {
  const prompts: string[] = [];
  const sender = async ({ plan }: { plan: EnginePlan }) => {
    const f0 = failures.find((x) => x.times > 0);
    if (f0) { f0.times--; throw Object.assign(new Error(`custom program error: 0x${f0.code.toString(16)}`), {}); }
    prompts.push(plan.instructions.map((i) => i.data.toString()).join("+"));
    for (const i of plan.instructions) f.land(i.data.toString());
    if (plan.created && f.acct) f.acct.address = plan.created;
    return `sig${prompts.length}`;
  };
  return { prompts, d: { adapter: f as unknown as EngineAdapter, connection: {} as never, wallet: { publicKey: OWNER }, sender: sender as never, sleep: async () => {} } };
};

describe("sizeForNotional", () => {
  it("is exact integer math in POS_SCALE units", () => { expect(sizeForNotional(20_000_000n, 1_500_000_000n)).toBe(13_333n); expect(sizeForNotional(1n, 0n)).toBe(0n); });
});
describe("depositFlow", () => {
  it("forgets shared reads first, so a cached 'no account' answer is looked at again before an account is created", async () => {
    let scans = 0;
    class A extends FakeAdapter { async findAccount() { await sharedRead("owner-scan:test", 30_000, async () => { scans++; return [] as unknown[]; }); return null; } }
    const a = new A();
    await a.findAccount(); expect(scans).toBe(1); // a cached empty answer exists
    const { d } = deps(a);
    let seen = 0; const orig = a.findAccount.bind(a); a.findAccount = async () => { const r = await orig(); seen = scans; return r; };
    await depositFlow(d, 5n);
    expect(seen).toBe(2); // the flow's own lookup re-ran the scan instead of reusing the cached answer
  });
  it("first deposit = ONE transaction that creates the account and deposits into the created address", async () => {
    const f = new FakeAdapter(), { d, prompts } = deps(f);
    const r = await depositFlow(d, 100_000_000n);
    expect(r.created).toBe(true);
    expect(prompts).toEqual(["create+deposit"]);
    expect(f.depositTarget!.equals(r.account)).toBe(true);
    expect(f.acct!.capital).toBe(100_000_000n);
    expect(f.remembered).toHaveLength(1);           // the new account is remembered at once (owner scans lag on public RPC)
    expect(f.remembered[0][1].equals(r.account)).toBe(true);
  });
  it("later deposits reuse the account (no second account) and reject zero", async () => {
    const f = new FakeAdapter(), { d, prompts } = deps(f);
    await depositFlow(d, 5n);
    const r2 = await depositFlow(d, 6n);
    expect(r2.created).toBe(false);
    expect(prompts).toEqual(["create+deposit", "deposit"]);
    await expect(depositFlow(d, 0n)).rejects.toThrow(/> 0/);
  });
});
describe("openFlow / closeFlow", () => {
  const funded = async () => { const f = new FakeAdapter(), x = deps(f); await depositFlow(x.d, 1_000n); x.prompts.length = 0; return { f, ...x }; };
  it("loops fills when the matcher clamps: 10 units at 4 per fill = 3 txs, filled in full", async () => {
    const { f, d, prompts } = await funded();
    const r = await openFlow(d, { marketId: "M", side: "long", size: 10_000_000n });
    expect(prompts).toHaveLength(3);
    expect(r.filled).toBe(10_000_000n);
    expect(f.acct!.positions[0]).toMatchObject({ side: "long", size: 10_000_000n });
  });
  it("accepts a fill of >= 97% of the wanted size and stops (no dust loop)", async () => {
    const { f, d, prompts } = await funded(); f.maxFill = 9_800_000n;
    const r = await openFlow(d, { marketId: "M", side: "short", size: 10_000_000n });
    expect(prompts).toHaveLength(1);
    expect(r.filled).toBe(9_800_000n);
  });
  it("a landed fill that does not move the position stops after ONE send instead of re-planning on a stale read", async () => {
    const { f, d, prompts } = await funded(); f.stall = true;
    await expect(openFlow(d, { marketId: "M", side: "long", size: 1_000_000n })).rejects.toThrow(/did not move/);
    expect(prompts).toHaveLength(1);
  });
  it("a lagging read (account shown from before the fill for 3 reads) does not cause a second, overfilling fill", async () => {
    const { f, d, prompts } = await funded();
    const real = f.getAccount.bind(f); let lag = 0, snap: EngineAccount | null = null;
    f.getAccount = async () => { if (lag > 0) { lag--; return snap; } return real(); };
    const send = (d as { sender: (x: { plan: EnginePlan }) => Promise<string> }).sender;
    (d as { sender: unknown }).sender = async (x: { plan: EnginePlan }) => {
      if (x.plan.label === "open") { snap = JSON.parse(JSON.stringify(f.acct, (_k, v) => (typeof v === "bigint" ? `${v}n` : v)), (_k, v) => (typeof v === "string" && /^-?\d+n$/.test(v) ? BigInt(v.slice(0, -1)) : v)); snap!.address = f.acct!.address; snap!.owner = OWNER; lag = 3; }
      return send(x);
    };
    f.maxFill = 10_000_000n;
    const r = await openFlow(d, { marketId: "M", side: "long", size: 10_000_000n });
    expect(prompts).toHaveLength(1);
    expect(r.filled).toBe(10_000_000n);
  });
  it("refuses with no account / zero size", async () => {
    const f = new FakeAdapter(), { d } = deps(f);
    await expect(openFlow(d, { marketId: "M", side: "long", size: 1n })).rejects.toThrow(/deposit first/);
    await expect(openFlow(d, { marketId: "M", side: "long", size: 0n })).rejects.toThrow(/> 0/);
  });
  it("closeFlow closes, settles flat-leg PnL (only when there is some) and leaves no position", async () => {
    const { f, d, prompts } = await funded();
    await openFlow(d, { marketId: "M", side: "long", size: 1_000_000n }); prompts.length = 0;
    f.flatPnl = true;
    const r = await closeFlow(d, { marketId: "M" });
    expect(prompts).toEqual(["close", "settle"]);
    expect(r.account.positions).toHaveLength(0);
  });
  it("closeFlow pins the close to the size it read (raw basis), so a second, staler SDK read cannot size it", async () => {
    const { f, d } = await funded();
    await openFlow(d, { marketId: "M", side: "long", size: 3_000_000n });
    await closeFlow(d, { marketId: "M" });
    expect(f.closeSizes).toEqual([3_000_000n]);
  });
  it("after a landed fill that never showed, a retry is refused while the read still shows the old position, and goes through once it moved", async () => {
    const { f, d, prompts } = await funded();
    f.stall = true;
    await expect(openFlow(d, { marketId: "M", side: "long", size: 1_000_000n })).rejects.toThrow(/did not move/);
    f.stall = false;
    await expect(openFlow(d, { marketId: "M", side: "long", size: 1_000_000n })).rejects.toThrow(/does not show it yet/);
    expect(prompts).toHaveLength(1);
    f.land("open:1000000:long"); // the lagging RPC catches up: the earlier fill is visible
    const r = await openFlow(d, { marketId: "M", side: "long", size: 1_000_000n });
    expect(prompts).toHaveLength(2);
    expect(r.filled).toBe(1_000_000n);
  });
  it("N4: closing the position clears the stalled-open guard, so a later open back at the same size is not refused", async () => {
    const { f, d, prompts } = await funded();
    f.stall = true;
    await expect(openFlow(d, { marketId: "M", side: "long", size: 1_000_000n })).rejects.toThrow(/did not move/);
    f.stall = false;
    f.land("open:1000000:long"); // the RPC catches up ...
    await closeFlow(d, { marketId: "M" }); // ... and the user closes: the position is back at the size the stalled open started from (flat)
    const r = await openFlow(d, { marketId: "M", side: "long", size: 1_000_000n });
    expect(r.filled).toBe(1_000_000n);
    expect(prompts.length).toBeGreaterThanOrEqual(3);
  });
  it("withdraw settles first when needed, then withdraws; closing the account needs it empty", async () => {
    const { f, d, prompts } = await funded();
    f.flatPnl = true;
    const w = await withdrawFlow(d);
    expect(prompts).toEqual(["settle", "withdraw:all"]);
    expect(w.account.capital).toBe(0n);
    await closeAccountFlow(d);
    expect(prompts.at(-1)).toBe("closeacct");
    f.acct!.capital = 1n;
    await expect(closeAccountFlow(d)).rejects.toThrow(/withdraw everything/);
  });
});
describe("sendWithRetry", () => {
  const mk = () => { const f = new FakeAdapter(); return { f, ...deps(f, [{ code: 126, times: 2 }]) }; };
  it("re-plans and re-sends on the adapter's transient refusals (126 x2, then lands)", async () => {
    const { f, d, prompts } = mk(); let plans = 0;
    const r = await sendWithRetry({ adapter: f as unknown as EngineAdapter, connection: d.connection, wallet: d.wallet, sender: d.sender, sleep: d.sleep, plan: async () => { plans++; return { label: "x", instructions: [ix("noop")], signers: [] }; } });
    expect(plans).toBe(3);
    expect(prompts).toHaveLength(1);
    expect(r.signature).toBe("sig1");
  });
  it("a non-transient refusal is raised as EngineRefusal with the adapter's explanation; no retry", async () => {
    const f = new FakeAdapter(); let sends = 0;
    const sender = async () => { sends++; throw new Error("custom program error: 0x1f5"); };
    const e = await sendWithRetry({ adapter: f as unknown as EngineAdapter, connection: {} as never, wallet: { publicKey: OWNER }, sender: sender as never, sleep: async () => {}, plan: async () => ({ label: "withdraw from LP vault", instructions: [], signers: [] }) }).then(() => null, (x) => x);
    expect(e).toBeInstanceOf(EngineRefusal);
    expect(e.code).toBe(501);
    expect(e.message).toBe("withdraw from LP vault: explained 501");
    expect(sends).toBe(1);
  });
  it("a refusal that never clears gives up after `attempts`, still as EngineRefusal", async () => {
    const f = new FakeAdapter(); let sends = 0;
    const sender = async () => { sends++; throw new Error("custom program error: 0x7e"); };
    const e = await sendWithRetry({ adapter: f as unknown as EngineAdapter, connection: {} as never, wallet: { publicKey: OWNER }, attempts: 3, sender: sender as never, sleep: async () => {}, plan: async () => ({ label: "t", instructions: [], signers: [] }) }).then(() => null, (x) => x);
    expect(e).toBeInstanceOf(EngineRefusal);
    expect(sends).toBe(3);
  });
  it("errorCodeOf reads hex, JSON and cause-chained errors; null otherwise", () => {
    expect(errorCodeOf(new Error("Transaction simulation failed: custom program error: 0x1f4"))).toBe(500);
    expect(errorCodeOf(new Error('{"InstructionError":[2,{"Custom":126}]}'))).toBe(126);
    expect(errorCodeOf(new Error("outer", { cause: new Error("custom program error: 0x6a") }))).toBe(106);
    expect(errorCodeOf(new Error("blockhash expired"))).toBeNull();
  });
});

describe("an action that landed is done, whatever the read after it says (an error keeps the typed amount, and the next press does it again)", () => {
  const start = (capital = 50_000_000n) => { const f = new FakeAdapter(); f.land("create"); f.acct!.capital = capital; return f; };
  const busy = (f: FakeAdapter, times: number) => { let left = times; const first = { ...f.acct!, positions: [...f.acct!.positions] }; f.findAccount = async () => first; /* what the press read, not a live view */ f.getAccount = async () => { if (left-- > 0) throw new Error("429 Too Many Requests"); return f.acct; }; };
  it.each([["always busy", 99, null], ["busy once", 1, 0n]])("withdraw, %s: one withdrawal, no error", async (_n, times, capital) => {
    const f = start(), { d, prompts } = deps(f); busy(f, times);
    const r = await withdrawFlow(d, 10_000_000n);
    expect(prompts).toEqual(["withdraw:10000000"]);
    expect(r.account?.capital ?? null).toBe(capital);
  });
  it("open, busy once after the fill: the order is filled once", async () => {
    const f = start(), { d, prompts } = deps(f); busy(f, 1);
    expect((await openFlow(d, { marketId: "M", side: "long", size: 3_000_000n })).filled).toBe(3_000_000n);
    expect(prompts).toHaveLength(1);
  });
  it("open, never readable: the box is cleared (partlyFilled), and nothing more is sent", async () => {
    const f = start(), { d, prompts } = deps(f); busy(f, 99);
    const e = await openFlow(d, { marketId: "M", side: "long", size: 3_000_000n }).catch((x: unknown) => x);
    expect((e as Error).message).toMatch(/did not move after a landed fill/);
    expect(partlyFilled(e)).toBe(true);
    expect(prompts).toHaveLength(1);
  });
  it("close, never readable: says it went through, and closes once", async () => {
    const f = start(), { d, prompts } = deps(f); f.land("open:3000000:long"); busy(f, 99);
    await expect(closeFlow(d, { marketId: "M" })).rejects.toThrow(CLOSE_NOT_SHOWN);
    expect(prompts).toEqual(["close"]);
  });
  it("a read that never answers holds the page for seconds, not minutes, after a withdrawal and after a fill", async () => {
    vi.useFakeTimers();
    try {
      for (const run of [(d: FlowDeps) => withdrawFlow(d, 10_000_000n), (d: FlowDeps) => openFlow(d, { marketId: "M", side: "long", size: 3_000_000n })]) {
        const f = start(), { d, prompts } = deps(f), first = { ...f.acct!, positions: [] };
        f.findAccount = async () => first; f.getAccount = () => new Promise<never>(() => {});
        const t0 = Date.now(); let end = 0;
        const p = run(d).then(() => { end = Date.now(); }, () => { end = Date.now(); });
        for (let i = 0; i < 120 && !end; i++) await vi.advanceTimersByTimeAsync(1_000);
        expect(end).toBeGreaterThan(0); expect(end - t0).toBeLessThanOrEqual(36_000); await p;
        expect(prompts).toHaveLength(1);
      }
    } finally { vi.useRealTimers(); }
  });
});
