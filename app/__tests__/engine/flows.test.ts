// @vitest-environment node
/** Flow logic against an in-memory adapter: close loop, one-prompt first deposit, transient retry, refusal decoding, stall guards. */
import { describe, it, expect, vi } from "vitest";
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import type { EngineAccount, EngineAdapter, EnginePlan, EnginePosition } from "@/lib/engine/types";
import { type FlowDeps, CLOSE_NOT_SHOWN, closeAccountFlow, closeFlow, depositFlow, withdrawFlow } from "@/lib/engine/flows";
import { EngineRefusal, errorCodeOf, sendWithRetry } from "@/lib/engine/send";
import { sharedRead } from "@/lib/engine/poll";

const OWNER = Keypair.generate().publicKey, TOKEN = Keypair.generate().publicKey;
const ix = (tag: string) => new TransactionInstruction({ programId: PublicKey.default, keys: [], data: Buffer.from(tag) });

/** a minimal exchange: one market "M" (mark $100), positions in POS_SCALE units */
type Side = "long" | "short";
class FakeAdapter implements Partial<EngineAdapter> {
  kind = "lean" as const; capabilities = {} as never;
  acct: EngineAccount | null = null; flatPnl = false;
  plans: string[] = [];
  private pos(side: Side, size: bigint): EnginePosition { return { marketId: "M", symbol: "M", side, size, rawSize: size, closeSize: size, notional: size * 100n, unsettledPnl: 0n, bookedPnl: 0n, pnl: 0n, maintenanceMargin: 0n }; }
  async findAccount() { return this.acct; }
  async getAccount() { return this.acct; }
  async quoteTokenAccount() { return TOKEN; }
  async planCreateAccount(): Promise<EnginePlan> { const k = Keypair.generate(); return { label: "create", instructions: [ix("create")], signers: [k], created: k.publicKey }; }
  async planDeposit(a: { account: PublicKey; amount: bigint }): Promise<EnginePlan> { this.deposit = a.amount; this.depositTarget = a.account; return { label: "deposit", instructions: [ix("deposit")], signers: [] }; }
  deposit = 0n; depositTarget: PublicKey | null = null; remembered: [PublicKey, PublicKey][] = [];
  rememberAccount(o: PublicKey, a: PublicKey) { this.remembered.push([o, a]); }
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

describe("depositFlow", () => {
  it("forgets shared reads first, so a cached 'no account' answer is looked at again before an account is created", async () => {
    let scans = 0;
    class A extends FakeAdapter { async findAccount() { await sharedRead("owner-scan:test", 30_000, async () => { scans++; return [] as unknown[]; }); return null; } }
    const a = new A();
    await a.findAccount(); expect(scans).toBe(1); // a cached empty answer exists
    const { d } = deps(a);
    let seen = 0; const orig = a.findAccount.bind(a); a.findAccount = async () => { const r = await orig(); seen = scans; return r; };
    await depositFlow(d, 5n);
    expect(seen).toBe(3); // both of the flow's own lookups ran the scan instead of reusing the cached answer
  });
  it("a list that left the account out once does not make a second account", async () => {
    const f = new FakeAdapter(), { d, prompts } = deps(f);
    await depositFlow(d, 5n); prompts.length = 0;
    const real = f.findAccount.bind(f); let n = 0; (f as { findAccount: unknown }).findAccount = async () => (n++ === 0 ? null : real());
    const r = await depositFlow(d, 7n);
    expect(r.created).toBe(false); expect(prompts).toEqual(["deposit"]);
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
describe("closeFlow", () => {
  const funded = async () => { const f = new FakeAdapter(), x = deps(f); await depositFlow(x.d, 1_000n); x.prompts.length = 0; return { f, ...x }; };
  it("closeFlow closes, settles flat-leg PnL (only when there is some) and leaves no position", async () => {
    const { f, d, prompts } = await funded();
    f.land("open:1000000:long");
    f.flatPnl = true;
    const r = await closeFlow(d, { marketId: "M" });
    expect(prompts).toEqual(["close", "settle"]);
    expect(r.account.positions).toHaveLength(0);
  });
  it("closeFlow pins the close to the size it read (raw basis), so a second, staler SDK read cannot size it", async () => {
    const { f, d } = await funded();
    f.land("open:3000000:long");
    await closeFlow(d, { marketId: "M" });
    expect(f.closeSizes).toEqual([3_000_000n]);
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
  it("close, never readable: says it went through, and closes once", async () => {
    const f = start(), { d, prompts } = deps(f); f.land("open:3000000:long"); busy(f, 99);
    await expect(closeFlow(d, { marketId: "M" })).rejects.toThrow(CLOSE_NOT_SHOWN);
    expect(prompts).toEqual(["close"]);
  });
  it("a read that never answers holds the page for seconds, not minutes, after a withdrawal and after a close", async () => {
    vi.useFakeTimers();
    try {
      for (const run of [(d: FlowDeps) => withdrawFlow(d, 10_000_000n), (d: FlowDeps) => closeFlow(d, { marketId: "M" })]) {
        const f = start(); f.land("open:3000000:long");
        const { d, prompts } = deps(f), first = { ...f.acct!, positions: [...f.acct!.positions] };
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
