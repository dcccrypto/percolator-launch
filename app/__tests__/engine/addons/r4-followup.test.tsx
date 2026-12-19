// @vitest-environment happy-dom
/** Review round 4 on #4051 (N1..N3 + the limitPx 0n guard): per-case no-prices line, launcher re-check at two commitments and after a wait, 0n limit, custody mint resume. No validator. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import { companions } from "@percolator/lean";
import { tradeGate, noPricesLine, NO_PRICES_LINE, NO_PRICES_LINE_CLOSE_ON } from "@/lib/engine/addons/views/quote";
import { MarketLimitsList } from "@/components/lean/addons/MarketLimitsPanel";
import { limitsView } from "@/lib/engine/addons/views/limits";
import { fundingView } from "@/lib/engine/addons/views/funding";
import { rcTradeFlow } from "@/lib/engine/addons/views/rc";
import { launchMarketFlow } from "@/lib/engine/addons/launcher/flows";
import { newLaunchSession, DEFAULT_LAUNCH } from "@/lib/engine/addons/launcher/plans";
import { memoryLaunchStore } from "@/lib/engine/addons/launcher/store";
import { mintPositionFlow, _pendingMintCount, _clearPendingMints } from "@/lib/engine/addons/custody/flows";
import type { AddonFlowDeps, AddonsContext } from "@/lib/engine/addons/context";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import { fixtureLimits } from "./limits-fixture";
import { ata, k as kk, nftWorld } from "./m5c-chain";

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/launcher/plans", async (orig) => {
  const m = await orig<typeof import("@/lib/engine/addons/launcher/plans")>();
  return { ...m, launchEnv: async () => ({ launcher: (globalThis as never as { __L: PublicKey }).__L, cfgKey: (globalThis as never as { __C: PublicKey }).__C }), buildLaunchPlans: () => [{ label: "create", instructions: [], signers: [] }, { label: "init", instructions: [], signers: [] }] };
});
const replanHook: { fn: null | ((orig: (...a: never[]) => Promise<unknown>, ...a: never[]) => Promise<unknown>) } = { fn: null };
vi.mock("@/lib/engine/addons/custody/plans", async (orig) => {
  const m = await orig<typeof import("@/lib/engine/addons/custody/plans")>();
  return { ...m, replanMint: (...a: never[]) => (replanHook.fn ? replanHook.fn(m.replanMint as never, ...a) : (m.replanMint as never as (...x: never[]) => Promise<unknown>)(...a)) };
});
afterEach(() => { cleanup(); replanHook.fn = null; });
const U = 1_000_000n;
const k = () => Keypair.generate().publicKey;

describe("N1: the no-prices line says what is true about Close", () => {
  it("tradeGate: position known -> the line does not say Close is off; unknown -> it does", () => {
    expect(tradeGate(null, true, U, false, true).block).toBe(NO_PRICES_LINE_CLOSE_ON);
    expect(tradeGate(null, true, U).block).toBe(NO_PRICES_LINE);
    expect(NO_PRICES_LINE_CLOSE_ON).toMatch(/Close position still works/); expect(NO_PRICES_LINE_CLOSE_ON).not.toMatch(/Close are off/);
    expect(NO_PRICES_LINE).toMatch(/Close are off/); expect(noPricesLine(true)).toBe(NO_PRICES_LINE_CLOSE_ON);
  });
  const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 0n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: 0n as never };
  const item = (o: Partial<MarketItem>): MarketItem => ({
    address: new PublicKey("11111111111111111111111111111112"), label: "Test", markPrice: 100n * U, funding: fundingView(null as unknown as RelayCfg, fm as never, 1040n), relayCfg: null,
    limits: limitsView(fixtureLimits), limitsInput: fixtureLimits, riskCfg: k(), position: null, nowSlot: 300n, ...o,
  });
  const noop = async () => {};
  const data = (items: MarketItem[]) => ({ items, error: null, status: null, actionError: null, busy: null, updateFunding: noop, updateLimits: noop, trade: noop, closePosition: noop });
  it("panel: with a position Close is on and the line says so; without one Close is off and the line says so", () => {
    render(<MarketLimitsList connected data={data([item({ limitsInput: null, limits: null, position: { side: "long", notional: 1n } })])} />);
    expect(screen.getByTestId("trade-close-111111")).toBeEnabled();
    expect(screen.getByTestId("trade-no-quote-111111").textContent).toBe(NO_PRICES_LINE_CLOSE_ON);
    cleanup();
    render(<MarketLimitsList connected data={data([item({ limitsInput: null, limits: null, position: null })])} />);
    expect(screen.getByTestId("trade-close-111111")).toBeDisabled();
    expect(screen.getByTestId("trade-no-quote-111111").textContent).toBe(NO_PRICES_LINE);
  });
});

describe("N2: the launcher re-checks the record at processed and confirmed and once more after a wait", () => {
  const launcher = k(), cfgKey = k(), creator = k();
  (globalThis as never as { __L: PublicKey }).__L = launcher; (globalThis as never as { __C: PublicKey }).__C = cfgKey;
  const inputs = { feed: { label: "BTC", symbol: "BTC", feed: k(), feedType: 1, feedId: Buffer.alloc(32, 7), shard: 0 }, initPrice: 100_000_000n, ...DEFAULT_LAUNCH };
  const mkRec = (market: PublicKey, c: PublicKey) => { const b = Buffer.alloc(companions.launcher.MARKET_RECORD_SIZE); b.writeUInt32LE(0x524d4c50, 0); b[5] = 0; market.toBuffer().copy(b, 40); c.toBuffer().copy(b, 72); return { owner: launcher, data: b }; };
  const inUse = () => Object.assign(new Error("Transaction simulation failed"), { logs: ["Allocate: account Address { address: X, base: None } already in use"] });
  it("the first re-check (both commitments) misses, the read after the wait sees our record: step 2 goes out, one wait", async () => {
    const store = memoryLaunchStore(), s = newLaunchSession(inputs as never, creator);
    const seen: string[] = [], waits: number[] = []; let sends = 0, phase = 0;
    const conn = { getMultipleAccountsInfo: async (_k: unknown, c: string) => { seen.push(c); return [phase === 1 ? mkRec(s.market.publicKey, creator) : null]; } };
    const sender = async () => { if (++sends === 1) { phase = 0; throw inUse(); } return { signature: "s2" }; };
    const ctx = { conn, lean: { isTransientError: () => false, explainError: () => "x" }, dep: {} };
    const sleep = async (ms: number) => { waits.push(ms); phase = 1; };
    const r = await launchMarketFlow({ ctx: ctx as never, wallet: { publicKey: creator } as never, sender: sender as never, sleep }, inputs as never, s, store);
    expect(seen).toEqual(["confirmed", "processed", "confirmed", "processed"]); // resume read, then the re-check

    expect(waits).toEqual([1500]);
    expect(sends).toBe(2); expect(r.session.done).toEqual([true, true]);
  });
  it("a record that is not ours after the wait too: the session is dropped (no extra wait forever)", async () => {
    const store = memoryLaunchStore(), waits: number[] = [];
    const conn = { getMultipleAccountsInfo: async () => [{ owner: k(), data: Buffer.alloc(0) }] };
    const ctx = { conn, lean: { isTransientError: () => false, explainError: () => "x" }, dep: {} };
    await expect(launchMarketFlow({ ctx: ctx as never, wallet: { publicKey: creator } as never, sender: (async () => { throw inUse(); }) as never, sleep: async (ms: number) => { waits.push(ms); } }, inputs as never, undefined, store)).rejects.toThrow(/already|in use|start/i);
    expect(waits).toEqual([1500]);
  });
});

describe("hardening: a passed limitPx of 0n is never sent as 'no limit' on an opening order", () => {
  it("falls back to the derived limit", async () => {
    const sent: Array<bigint | undefined> = [];
    const d = { ctx: { lean: { findAccount: async () => ({ address: k() }), isTransientError: () => false, explainError: () => "x" }, dep: {} } as never, wallet: { publicKey: k() } as never, sender: (async () => ({ signature: "s" })) as never, sleep: async () => {} };
    const io = { read: (async () => ({ input: fixtureLimits, marketAddress: k() })) as never, plan: (async (_c: unknown, p: { limitPx?: bigint }) => { sent.push(p.limitPx); return { label: "x", signers: [], instructions: [] }; }) as never };
    await rcTradeFlow(d as never, { cfgAddress: k(), buys: true, qty: U, limitPx: 0n }, io);
    expect(sent[0]).toBeGreaterThan(0n);
  });
});

describe("N3/F6: a failed custody mint transaction 2 is resumed, not re-prepared", () => {
  const wallet = (kp: Keypair) => ({ publicKey: kp.publicKey, signTransaction: vi.fn(async (tx: never) => tx) });
  type Plan = { label: string; instructions: TransactionInstruction[]; signers: Keypair[] };
  /** what a landed transaction does on this stand-in chain: tx 1 leaves a zeroed custody-owned record, tx 2 opens it (magic) */
  const landedMint = Keypair.generate().publicKey;
  const landed = (w: ReturnType<typeof nftWorld>, plan: Plan & { created?: PublicKey }) => {
    if (plan.label === "prepare position NFT") w.chain.put(plan.created!, w.program, Buffer.alloc(144));
    if (plan.label === "mint position NFT") { const b = Buffer.alloc(144); b.writeUInt32LE(0x53554350, 0); plan.signers[1].publicKey.toBuffer().copy(b, 72); landedMint.toBuffer().copy(b, 104); w.chain.put(plan.signers[0].publicKey, w.program, b); }
  };
  const mkCtx = (w: ReturnType<typeof nftWorld>) => ({
    conn: w.chain, dep: { custody: { program: w.program } },
    lean: { deployment: { programs: { percolator: w.core }, dex: w.dex, quoteMint: w.quote }, isTransientError: () => false, explainError: () => "x", info: async () => ({ quoteDecimals: 6 }), quoteTokenAccount: async (o: PublicKey) => ata(w.quote, o),
      planDeposit: async (a: { account: PublicKey }) => ({ label: "deposit", signers: [], instructions: [new TransactionInstruction({ programId: w.core, data: Buffer.from([6]), keys: [{ pubkey: a.account, isSigner: false, isWritable: true }] })] }) },
  }) as unknown as AddonsContext;
  it("tx 2 fails: plain error; next press sends ONLY tx 2 (reused tx 1 not re-sent) with a new portfolio key; a landed tx 2 clears the map", async () => {
    _clearPendingMints();
    const w = nftWorld(), sent: Plan[] = [];
    let failTx2 = true;
    const d = { ctx: mkCtx(w), wallet: wallet(w.holder), sleep: async () => {}, sender: async ({ plan }: { plan: Plan }) => { if (plan.label === "mint position NFT" && failTx2) throw new Error("blockhash expired"); sent.push(plan); landed(w, plan); return "SIG"; } } as unknown as AddonFlowDeps;
    await expect(mintPositionFlow(d, { deposit: 5_000_000n })).rejects.toThrow(/position NFT was prepared.*blockhash expired.*Press Mint again before you leave this page.*checks what already landed/s);
    expect(sent.map((p) => p.label)).toEqual(["prepare position NFT"]);
    expect(_pendingMintCount()).toBe(1);
    failTx2 = false;
    const r = await mintPositionFlow(d, { deposit: 5_000_000n });
    expect(sent.map((p) => p.label)).toEqual(["prepare position NFT", "mint position NFT"]); // no second prepare
    expect(sent[1].signers.map((x) => x.publicKey.toBase58())).toContain(r.portfolio.toBase58());
    expect(sent[1].signers.map((x) => x.publicKey.toBase58())).toContain(r.rec.toBase58());
    expect(r.signatures).toEqual(["SIG"]);
    expect(_pendingMintCount()).toBe(0);
    // a fresh press after success starts over (2 prompts)
    await mintPositionFlow(d, {});
    expect(sent.map((p) => p.label).slice(2)).toEqual(["prepare position NFT", "mint position NFT"]);
  });
  it("the retry's tx 2 uses a different portfolio than the failed one", async () => {
    _clearPendingMints();
    const w = nftWorld(), tx2: Plan[] = [];
    let n = 0;
    const d = { ctx: mkCtx(w), wallet: wallet(w.holder), sleep: async () => {}, sender: async ({ plan }: { plan: Plan }) => { if (plan.label === "mint position NFT") { tx2.push(plan); if (++n === 1) throw new Error("x"); } landed(w, plan); return "SIG"; } } as unknown as AddonFlowDeps;
    await expect(mintPositionFlow(d)).rejects.toThrow();
    await mintPositionFlow(d);
    const [a, b] = tx2.map((p) => p.signers.map((s) => s.publicKey.toBase58()));
    expect(a).toHaveLength(2); expect(b).toHaveLength(2);
    expect(a.filter((x) => b.includes(x))).toHaveLength(1); // rec is the same, the portfolio differs
    _clearPendingMints();
  });
  const mk = (w: ReturnType<typeof nftWorld>, kp: Keypair, sent: Plan[], hook: (plan: Plan) => void = () => {}) =>
    ({ ctx: mkCtx(w), wallet: wallet(kp), sleep: async () => {}, sender: async ({ plan }: { plan: Plan }) => { sent.push(plan); hook(plan); landed(w, plan); return "SIG"; } }) as unknown as AddonFlowDeps;
  it("R4-1: tx 2 landed but was not seen (sender throws after landing) -> retry clears the entry and sends NO new tx 2", async () => {
    _clearPendingMints();
    const w = nftWorld(), sent: Plan[] = [];
    const d = { ...mk(w, w.holder, sent), sender: async ({ plan }: { plan: Plan }) => { sent.push(plan); landed(w, plan); if (plan.label === "mint position NFT") throw new Error("Confirmation timeout, tx may still land"); return "SIG"; } } as unknown as AddonFlowDeps;
    await expect(mintPositionFlow(d)).rejects.toThrow(/Confirmation timeout/);
    expect(_pendingMintCount()).toBe(1);
    const before = sent.length;
    const r = await mintPositionFlow(d);
    expect(sent.length).toBe(before); // nothing sent
    expect(r.alreadyMinted).toBe(true);
    expect(_pendingMintCount()).toBe(0);
    // and the next press is a new mint
    await mintPositionFlow(mk(w, w.holder, sent));
    expect(sent.map((p) => p.label).slice(before)).toEqual(["prepare position NFT", "mint position NFT"]);
  });
  const failFirstTx2 = (w: ReturnType<typeof nftWorld>, sent: Plan[], state: { fail: boolean }) =>
    ({ ...mk(w, w.holder, sent), sender: async ({ plan }: { plan: Plan }) => { if (plan.label === "mint position NFT" && state.fail) throw new Error("x"); sent.push(plan); landed(w, plan); return "SIG"; } }) as unknown as AddonFlowDeps;
  const chainOf = (w: ReturnType<typeof nftWorld>) => w.chain as unknown as { accts: Map<string, unknown>; getAccountInfo: (k: PublicKey, c?: string) => Promise<unknown> };
  it("R4-1: the record is owned by another program -> entry dropped (definitive), a NEW mint starts", async () => {
    _clearPendingMints();
    const w = nftWorld(), sent: Plan[] = [], st = { fail: true };
    const d = failFirstTx2(w, sent, st);
    await expect(mintPositionFlow(d)).rejects.toThrow();
    w.chain.put(sent[0].created!, Keypair.generate().publicKey, Buffer.alloc(144)); // now held by someone else
    st.fail = false;
    const r = await mintPositionFlow(d);
    expect(sent.map((p) => p.label)).toEqual(["prepare position NFT", "prepare position NFT", "mint position NFT"]);
    expect(r.rec.equals(sent[0].created!)).toBe(false);
    expect(_pendingMintCount()).toBe(0);
  });
  it("R6-N1: null at processed but present at confirmed -> resumes (sends only tx 2), no new prepare", async () => {
    _clearPendingMints();
    const w = nftWorld(), sent: Plan[] = [], st = { fail: true };
    const d = failFirstTx2(w, sent, st);
    await expect(mintPositionFlow(d)).rejects.toThrow();
    const c = chainOf(w), orig = c.getAccountInfo.bind(c);
    c.getAccountInfo = async (k, cm) => (cm === "processed" ? null : orig(k, cm));
    st.fail = false;
    const r = await mintPositionFlow(d);
    expect(sent.map((p) => p.label)).toEqual(["prepare position NFT", "mint position NFT"]);
    expect(r.rec.equals(sent[0].created!)).toBe(true);
    expect(_pendingMintCount()).toBe(0);
  });
  it("R6-N1: null on every read -> plain 'press Mint again', entry KEPT, nothing sent (no new prepare); one wait", async () => {
    _clearPendingMints();
    const w = nftWorld(), sent: Plan[] = [], st = { fail: true }, waits: number[] = [];
    const d = { ...failFirstTx2(w, sent, st), sleep: async (ms: number) => { waits.push(ms); } } as AddonFlowDeps;
    await expect(mintPositionFlow(d)).rejects.toThrow();
    const c = chainOf(w), orig = c.getAccountInfo.bind(c); const seen: string[] = [];
    c.getAccountInfo = async (_k, cm) => { seen.push(String(cm)); return null; };
    st.fail = false;
    await expect(mintPositionFlow(d)).rejects.toThrow(/Wait a moment and press Mint again/);
    expect(sent.map((p) => p.label)).toEqual(["prepare position NFT"]);
    expect(_pendingMintCount()).toBe(1); expect(waits).toEqual([1500]); expect(seen[0]).toBe("processed"); expect(seen).toContain("confirmed");
    // the chain comes back: the next press continues the same mint
    c.getAccountInfo = orig;
    const r = await mintPositionFlow(d);
    expect(sent.map((p) => p.label)).toEqual(["prepare position NFT", "mint position NFT"]);
    expect(r.rec.equals(sent[0].created!)).toBe(true);
  });
  it("R6-N1: transient replan error (rent lookup) -> entry KEPT, 'try again', next press continues the same mint", async () => {
    _clearPendingMints();
    const w = nftWorld(), sent: Plan[] = [], st = { fail: true };
    const d = failFirstTx2(w, sent, st);
    await expect(mintPositionFlow(d)).rejects.toThrow();
    st.fail = false;
    const orig = w.chain.getMinimumBalanceForRentExemption;
    (w.chain as unknown as { getMinimumBalanceForRentExemption: () => Promise<number> }).getMinimumBalanceForRentExemption = async () => { throw new Error("rpc down"); };
    await expect(mintPositionFlow(d)).rejects.toThrow(/rpc down.*kept: try again/s);
    expect(_pendingMintCount()).toBe(1);
    (w.chain as unknown as { getMinimumBalanceForRentExemption: unknown }).getMinimumBalanceForRentExemption = orig;
    const r = await mintPositionFlow(d);
    expect(sent.map((p) => p.label)).toEqual(["prepare position NFT", "mint position NFT"]);
    expect(r.rec.equals(sent[0].created!)).toBe(true);
  });
  it("R6-N1: the SDK's plan-mismatch refusal -> entry dropped, the next press starts fresh", async () => {
    _clearPendingMints();
    const w = nftWorld(), sent: Plan[] = [], st = { fail: true };
    const d = failFirstTx2(w, sent, st);
    await expect(mintPositionFlow(d)).rejects.toThrow();
    st.fail = false;
    // a plan that differs from the one transaction 1 was made from: the real replanOpen refuses it
    replanHook.fn = (orig, ...a) => { const [ctx, plan, args] = a as unknown as [unknown, { nftMint: PublicKey }, unknown]; return orig(ctx as never, { ...plan, nftMint: Keypair.generate().publicKey } as never, args as never); };
    await expect(mintPositionFlow(d)).rejects.toThrow(/dropped.*start a new one/s);
    expect(_pendingMintCount()).toBe(0);
    replanHook.fn = null;
    const r = await mintPositionFlow(d);
    expect(sent.map((p) => p.label)).toEqual(["prepare position NFT", "prepare position NFT", "mint position NFT"]);
    expect(r.rec.equals(sent[0].created!)).toBe(false);
  });
  it("R6-N3: alreadyMinted returns the portfolio and NFT mint read from the record (the one that landed)", async () => {
    _clearPendingMints();
    const w = nftWorld(), sent: Plan[] = [];
    const d = { ...mk(w, w.holder, sent), sender: async ({ plan }: { plan: Plan }) => { sent.push(plan); landed(w, plan); if (plan.label === "mint position NFT") throw new Error("Confirmation timeout"); return "SIG"; } } as unknown as AddonFlowDeps;
    await expect(mintPositionFlow(d)).rejects.toThrow();
    const landedPortfolio = sent[1].signers[1].publicKey;
    const r = await mintPositionFlow(d);
    expect(r.alreadyMinted).toBe(true);
    expect(r.portfolio.equals(landedPortfolio)).toBe(true);
    expect(r.nftMint.equals(landedMint)).toBe(true);
  });
  it("R6-N2: the tx 2 failure text only promises what holds", async () => {
    _clearPendingMints();
    const w = nftWorld(), sent: Plan[] = [];
    await expect(mintPositionFlow(failFirstTx2(w, sent, { fail: true }))).rejects.not.toThrow(/minted twice|prepared or minted/);
    _clearPendingMints();
  });
  it("another wallet's pending mint is never resumed; A's own retry after the other wallet continues A's mint", async () => {
    _clearPendingMints();
    const w = nftWorld(), sent: Plan[] = [], other = Keypair.generate();
    let fail = true;
    const mkd = (kp: Keypair) => ({ ...mk(w, kp, sent), sender: async ({ plan }: { plan: Plan }) => { if (plan.label === "mint position NFT" && fail) throw new Error("x"); sent.push(plan); landed(w, plan); return "SIG"; } }) as unknown as AddonFlowDeps;
    await expect(mintPositionFlow(mkd(w.holder))).rejects.toThrow();
    fail = false;
    const r = await mintPositionFlow(mkd(other)); // another wallet: fresh prepare + mint, A's entry stays
    expect(sent.map((p) => p.label)).toEqual(["prepare position NFT", "prepare position NFT", "mint position NFT"]);
    expect(r.rec.equals(sent[0].created!)).toBe(false);
    expect(_pendingMintCount()).toBe(1);
    // A's retry sends only tx 2
    const dA = mkd(w.holder);
    await mintPositionFlow(dA);
    expect(sent.map((p) => p.label).slice(3)).toEqual(["mint position NFT"]);
    expect(_pendingMintCount()).toBe(0);
  });
});
void kk;
