// @vitest-environment node
/**
 * The creator pays the liquidity of a market ONCE, whatever tabs, devices, late reads and late transactions do (council ui-launch-open-r1).
 * The chain here APPLIES the transactions as the programs do: the System program refuses to create or allocate an account twice, InitRisk may run any number of times per
 * market, InitReceiver once per side, Core takes every deposit. So what the creator pays is counted, not assumed.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { Keypair, PublicKey, SendTransactionError, SystemInstruction, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import { companions, classifyRiskCfgs } from "@percolator/lean";
import { DEFAULT_LAUNCH, type LaunchEnv, type LaunchInputs } from "@/lib/engine/addons/launcher/plans";
const { launcher: L, feedRelay: F } = companions;
const k = () => Keypair.generate().publicKey, U = 1_000_000n;
const me = Keypair.generate(), creator = me.publicKey, feedKey = k();
const P = { percolator: k(), dex: k(), mint: k(), vault: k(), rc: k(), relay: k(), token: new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA") };
const two = (size: number, magic: number, at: number, gap: number) => { const b = Buffer.alloc(size); b.writeUInt32LE(magic, 0); b.writeBigUInt64LE(2n, 8); k().toBuffer().copy(b, at); feedKey.toBuffer().copy(b, at + gap); return b; };
const env = { launcher: k(), cfgKey: k(), cfg: { protocolBps: 2000n, bufferBps: 1200n, lpBps: 3200n, minTradeFeeBps: 5n, bufCooldown: 0n, bufDelay: 300n, protocolOwner: k() }, percolator: P.percolator, dex: P.dex, quoteMint: P.mint,
  oracleAdapter: k(), insuranceModule: k(), feedRelay: P.relay, registry: k(), registryData: two(L.FEED_REGISTRY_SIZE, 0x52464c50, 64, 176), relayRoot: k(), relayRootData: two(F.ROOT_SIZE, 0x54525246, 192, 176), gate: null, rent: { record: 1, market: 2, adapter: 3, relay: 4 } } as unknown as LaunchEnv;
vi.mock("@/lib/engine/addons/launcher/plans", async (orig) => ({ ...(await orig<typeof import("@/lib/engine/addons/launcher/plans")>()), launchEnv: async () => env }));
import { launchAndOpenFlow, openTradingFlow, type OpenDeps } from "@/lib/engine/addons/launcher/open";
import { ALREADY_OPENING, enableTradingFlow, onceAddress, tradingStateOf } from "@/lib/engine/addons/views/enable";
import { CONFIRMATION_POLL } from "@/lib/tx";

const inputs: LaunchInputs = { feed: { label: "BTC", symbol: "BTC", feed: feedKey, feedType: 1, feedId: Buffer.alloc(32, 7), shard: 0 }, initPrice: 100n * U, ...DEFAULT_LAUNCH, oracleClass: 1 };
const depositIx = (pf: PublicKey, amount: bigint) => { const b = Buffer.alloc(9); b[0] = 6; b.writeBigUInt64LE(amount, 1); return new TransactionInstruction({ programId: P.percolator, data: b, keys: [pf, creator, P.vault, P.mint, P.dex, P.token].map((pubkey, i) => ({ pubkey, isSigner: i === 1, isWritable: i < 3 })) }); };
const is = (i: TransactionInstruction, p: PublicKey, op: number) => i.programId.equals(p) && i.data[0] === op;
const kindOf = (t: Transaction) => t.instructions.some((i) => is(i, P.percolator, 6)) ? "money" : t.instructions.some((i) => is(i, P.rc, 0)) ? "risk" : t.instructions.some((i) => i.programId.equals(P.relay)) ? "price" : "create";
interface Cfg { address: PublicKey; market: PublicKey; lp: PublicKey; rxLong: PublicKey; rxShort: PublicKey; lpAuth: PublicKey; t0Slot: bigint }
type St = { accts: Set<string>; cfgs: Cfg[]; cap: Map<string, bigint>; usdc: bigint };
function chain(o: { claims: boolean } = { claims: true }) {
  let st: St = { accts: new Set(), cfgs: [], cap: new Map(), usdc: 5_000n * U }, slot = 0n, bh = 0;
  const log: string[] = [], sigs = new Map<string, unknown>(), hidden = new Set<string>();
  const exec = (t: Transaction) => {
    const n: St = { accts: new Set(st.accts), cfgs: st.cfgs.map((c) => ({ ...c })), cap: new Map(st.cap), usdc: st.usdc };
    t.instructions.forEach((i, x) => {
      const no = (m: string): never => { throw new Error(`Error processing Instruction ${x}: ${m}`); };
      if (i.programId.equals(SystemProgram.programId) && SystemInstruction.decodeInstructionType(i) === "Create") { const a = i.keys[1].pubkey.toBase58(); if (n.accts.has(a)) no("account already in use"); n.accts.add(a); }
      if (o.claims && i.programId.equals(SystemProgram.programId) && SystemInstruction.decodeInstructionType(i) === "AllocateWithSeed") { const a = i.keys[0].pubkey.toBase58(); if (n.accts.has(a)) no("Allocate: account already in use"); n.accts.add(a); }
      if (is(i, P.rc, 0)) n.cfgs.push({ address: i.keys[0].pubkey, market: i.keys[4].pubkey, lp: i.keys[5].pubkey, rxLong: PublicKey.default, rxShort: PublicKey.default, lpAuth: new PublicKey(i.data.subarray(160, 192)), t0Slot: ++slot });
      if (is(i, P.rc, 12)) { const c = n.cfgs.find((y) => y.address.equals(i.keys[0].pubkey)) ?? no("invalid account data for instruction"); const side = i.data[1] === 1 ? "rxLong" : "rxShort"; if (!c[side].equals(PublicKey.default)) no("custom program error: 0x409"); c[side] = i.keys[3].pubkey; }
      if (is(i, P.percolator, 6)) { const a = Buffer.from(i.data).readBigUInt64LE(1), p = i.keys[0].pubkey.toBase58(); if (n.usdc < a) no("insufficient funds"); n.usdc -= a; n.cap.set(p, (n.cap.get(p) ?? 0n) + a); }
    });
    return n;
  };
  const conn = {
    rpcEndpoint: "http://fake", commitment: "confirmed", getMinimumBalanceForRentExemption: async (n: number) => 1000 + n, getBalance: async () => 90_000_000, getBalanceAndContext: async () => ({ context: { slot: 1 }, value: 90_000_000 }),
    getTokenAccountBalance: async () => ({ value: { amount: String(st.usdc) } }), getRecentPrioritizationFees: async () => [], getSlot: async () => 1, getBlockTime: async () => Math.floor(Date.now() / 1000), getGenesisHash: async () => "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
    getMultipleAccountsInfo: async (a: unknown[]) => a.map(() => null), getAccountInfo: async () => null, getLatestBlockhash: async () => ({ blockhash: new PublicKey(Buffer.alloc(32, ++bh)).toBase58(), lastValidBlockHeight: 100 }),
    simulateTransaction: async () => ({ value: { err: null, logs: [], unitsConsumed: 1000 } }),
    sendRawTransaction: async (raw: Uint8Array) => {
      const t = Transaction.from(raw), sig = new PublicKey(t.signature!.subarray(0, 32)).toBase58();
      const was = st; try { st = exec(t); } catch (e) { log.push(`${kindOf(t)} REFUSED ${(e as Error).message}`); throw new SendTransactionError({ action: "send", signature: "", transactionMessage: `Transaction simulation failed: ${(e as Error).message}`, logs: [] }); }
      if (hold?.(kindOf(t), () => { try { st = exec(t); log.push(`${kindOf(t)} landed late`); } catch (e) { log.push(`${kindOf(t)} late REFUSED ${(e as Error).message}`); } })) { st = was; log.push(`${kindOf(t)} in flight`); hidden.add(sig); return sig; }
      log.push(kindOf(t)); sigs.set(sig, null); if (loseConfirmation === kindOf(t)) hidden.add(sig); await onLand?.(kindOf(t)); return sig;
    },
    getSignatureStatuses: async ([s]: string[]) => ({ value: [hidden.has(s) || !sigs.has(s) ? null : { err: null, confirmationStatus: "confirmed" }] }),
  };
  let hold: ((kind: string, land: () => void) => boolean) | null = null;
  let loseConfirmation: string | null = null, onLand: ((kind: string) => Promise<void> | void) | null = null;
  const view = async (s: St, market: PublicKey) => {
    // the real selection rule of the app (classifyRiskCfgs from @percolator/lean): the creator's EARLIEST cfg
    const sel = classifyRiskCfgs({ market, record: { creator, market }, cfgs: s.cfgs.filter((c) => c.market.equals(market)).map((c) => ({ address: c.address, cfg: c })) as never }).selected?.cfg as unknown as Cfg | undefined;
    const cap = (p?: PublicKey) => (p ? s.cap.get(p.toBase58()) ?? 0n : 0n), rx = { long: cap(sel?.rxLong), short: cap(sel?.rxShort) }, lpEquity = cap(sel?.lp);
    const { stage } = tradingStateOf({ cfg: (sel ?? null) as never, lpEquity, rx }); // the app's own stage rule
    return { stage, lpEquity, rx, cfg: sel ? { lpAuth: sel.lpAuth } : null, cfgAddress: sel?.address ?? null, rc: sel ? { lpPortfolio: sel.lp, rxLong: sel.rxLong, rxShort: sel.rxShort } : null, market: { imBps: DEFAULT_LAUNCH.imBps, mmBps: DEFAULT_LAUNCH.mmBps, tradeFeeBps: DEFAULT_LAUNCH.tradeFeeBps }, walletBalance: s.usdc, provided: s.accts.has((await onceAddress(creator, market, "liquidity")).toBase58()) } as never;
  };
  const read = async (_: unknown, market: PublicKey) => view(st, market);
  /** a page (tab / device): own memory, same wallet; `approve(n)` runs while its nth prompt is open */
  const page = (name: string, approve: (n: number, kinds: string[]) => Promise<void> | void = () => {}) => {
    let n = 0;
    const sign = async (t: Transaction[]) => { log.push(`${name}: prompt [${t.map(kindOf)}]`); await approve(++n, t.map(kindOf)); t.forEach((x) => x.partialSign(me)); return t; };
    return { ctx: { conn, dep: { risk: { program: P.rc } }, lean: { isTransientError: () => false, explainError: (e: unknown) => String((e as Error).message ?? e), deployment: { programs: { percolator: P.percolator }, dex: P.dex, quoteMint: P.mint }, client: { deposit: async (a: { portfolio: PublicKey; amount: bigint }) => [depositIx(a.portfolio, a.amount)] } } },
      wallet: { publicKey: creator, signTransaction: async (t: Transaction) => (await sign([t]))[0], signAllTransactions: sign }, sleep: async () => {} } as unknown as OpenDeps;
  };
  return { page, read, view, log, snap: () => st, paid: () => 5_000n * U - st.usdc, cfgs: () => st.cfgs, outsiderRx: () => { st.cfgs[0].rxLong = k(); log.push("OUTSIDER InitReceiver side 1 (op 12, anyone)"); }, dustLp: () => { st.cap.set(st.cfgs[0].lp.toBase58(), 1n); }, lose: (x: string | null) => { loseConfirmation = x; }, onLand: (f: typeof onLand) => { onLand = f; }, hold: (f: typeof hold) => { hold = f; }, addCfg: (market: PublicKey) => { const lp = k(); st.cfgs.push({ address: k(), market, lp, rxLong: PublicKey.default, rxShort: PublicKey.default, lpAuth: creator, t0Slot: 0n }); return lp; }, has: (a: PublicKey) => st.accts.has(a.toBase58()), withdrawAll: () => { for (const c of st.cfgs) { st.usdc += st.cap.get(c.lp.toBase58()) ?? 0n; st.cap.set(c.lp.toBase58(), 0n); } } };
}
const args = () => ({ market: k(), creator, record: k(), lpAmount: 1_000n * U });
const ONCE = 1_010n * U;
beforeEach(() => { vi.spyOn(console, "info").mockImplementation(() => {}); CONFIRMATION_POLL.maxMs = 300; });
const settle = <T,>(p: Promise<T>) => p.then((v) => ({ ok: true as const, v }), (e) => ({ ok: false as const, e }));

for (const [name, flow] of [["openTradingFlow (2 approvals)", openTradingFlow], ["enableTradingFlow (step by step)", enableTradingFlow]] as const) describe(name, () => {
  it("two pages press Finish opening while both prompts are open: the creator pays once", async () => {
    const c = chain(), a = args(); let go!: () => void; const aDone = new Promise<void>((r) => { go = r; }); let bOpen!: () => void; const bPrompt = new Promise<void>((r) => { bOpen = r; });
    const A = settle(flow(c.page("A", async (n) => { if (n === 1) await bPrompt; }), a, { read: c.read })).then((r) => { go(); return r; });
    const B = settle(flow(c.page("B", async (n) => { if (n === 1) { bOpen(); await aDone; } }), a, { read: c.read }));
    await Promise.all([A, B]);
    expect(c.paid()).toBe(ONCE);
  });
  it("one page: everything landed, the next press gets one late read (market still shown without a risk controller): the creator pays once", async () => {
    const c = chain(), a = args(), old = c.snap();
    await flow(c.page("A"), a, { read: c.read });
    let n = 0; await settle(flow(c.page("A again"), a, { read: async (x: unknown, m: PublicKey) => (++n === 1 ? c.view(old, m) : c.read(x, m)) } as never));
    expect(c.paid()).toBe(ONCE);
  });
  it("the confirmation of the risk / money transaction is lost, then the creator presses again: paid once and open", async () => {
    for (const lost of ["risk", "money"]) {
      const c = chain(), a = args(); c.lose(lost);
      const r = await settle(flow(c.page("A"), a, { read: c.read })); expect(r.ok).toBe(false); c.lose(null);
      await flow(c.page("A again"), a, { read: c.read }); expect(c.paid()).toBe(ONCE); expect(c.cfgs()).toHaveLength(1);
    }
  });
  it("an outsider puts 1 atom into the LP account after the risk step, then the creator finishes: the liquidity chosen goes in", async () => {
    const c = chain(), a = args(); c.lose("risk"); await settle(flow(c.page("A"), a, { read: c.read })); c.lose(null); c.dustLp();
    const r = await flow(c.page("A again"), a, { read: c.read }); expect(c.paid()).toBe(ONCE);
  });
  it("an outsider creates ONE of the two settlement accounts (op 12 is open to anyone) right after the risk step: the opening can still be finished", async () => {
    const c = chain(), a = args(); let hit = false; c.onLand((x) => { if (x === "risk" && !hit) { hit = true; c.outsiderRx(); } });
    let r = await settle(flow(c.page("A"), a, { read: c.read }));
    for (let i = 0; i < 3 && !r.ok; i++) r = await settle(flow(c.page(`A press ${i + 2}`), a, { read: c.read }));
   
    expect(r.ok).toBe(true); expect(c.paid()).toBeLessThanOrEqual(ONCE);
  });
  it("the risk step is still on its way when the page is reloaded, and lands while the next prompt is open: paid once, one risk controller", async () => {
    const c = chain(), a = args(); let land: (() => void) | null = null;
    c.hold((kind, l) => { if (kind !== "risk" || land) return false; land = l; return true; });
    expect((await settle(flow(c.page("A"), a, { read: c.read }))).ok).toBe(false);
    let r = await settle(flow(c.page("reloaded", (n) => { if (n === 1) land!(); }), a, { read: c.read }));
    expect(r.ok).toBe(false); if (!r.ok) expect(r.e.message).toBe(ALREADY_OPENING);
    r = await settle(flow(c.page("again"), a, { read: c.read }));
    expect(r.ok).toBe(true); expect(c.paid()).toBe(ONCE); expect(c.cfgs()).toHaveLength(1);
  });
  it("the money landed, and later reads show the receivers but not the money: nothing is paid again", async () => {
    const c = chain(), a = args(); await flow(c.page("A"), a, { read: c.read });
    const torn = async (x: unknown, m: PublicKey) => ({ ...((await c.read(x, m)) as unknown as object), stage: "no-liquidity", lpEquity: 0n, rx: { long: 0n, short: 0n }, provided: false });
    const r = await settle(flow(c.page("A again"), a, { read: torn as never }));
    expect(r.ok).toBe(false); expect(c.paid()).toBe(ONCE);
  });
  it("a controller made without a claim (an earlier version of the app) that the first read misses: the money goes into the market's own one, once", async () => {
    const c = chain(), a = args(), lp = c.addCfg(a.market); let n = 0;
    const r = await settle(flow(c.page("A"), a, { read: (async (x: unknown, m: PublicKey) => (++n === 1 ? c.view({ ...c.snap(), cfgs: [] }, m) : c.read(x, m))) as never }));
    expect(r.ok).toBe(true); expect(c.paid()).toBe(ONCE); expect(c.snap().cap.get(lp.toBase58())).toBe(1_000n * U);
  });
  it("the creator took the liquidity out and adds it again: that is not refused", async () => {
    const c = chain(), a = args(); await flow(c.page("A"), a, { read: c.read }); c.withdrawAll(); const before = c.paid();
    await flow(c.page("A"), a, { read: c.read }); expect(c.paid() - before).toBe(1_000n * U);
  });
});
describe("launchAndOpenFlow", () => {
  it("the creator leaves the create page after approval 2 (the flow keeps running) and presses Finish opening on My markets before the risk step lands: the creator pays once", async () => {
    const c = chain(); let second: Promise<unknown> | null = null, release!: () => void; const firstDone = new Promise<void>((r) => { release = r; });
    let opened!: () => void; const shown = new Promise<void>((r) => { opened = r; }); let mkt: PublicKey, rec: PublicKey;
    const d = c.page("create page", () => {});
    c.onLand(async (kind) => { if (kind === "price" && !second) { second = settle(openTradingFlow(c.page("My markets", async () => { opened(); await firstDone; }), { market: mkt, record: rec, creator, lpAmount: 1_000n * U }, { read: c.read })); await shown; } });
    const store = { get: () => null, set: (_: string, v: string) => { try { const e = JSON.parse(v); if (e.market) { mkt = new PublicKey(e.market); rec = new PublicKey(e.record); } } catch { /* */ } }, remove: () => {} };
    const r = await launchAndOpenFlow(d, inputs, { lpAmount: 1_000n * U }, { read: c.read, store }); release();
    expect(r.opened.state.stage).toBe("ready"); await second;
    expect(c.paid()).toBe(ONCE);
  });
  it("stopped after any transaction (confirmation lost), then finished: paid once, one risk controller", async () => {
    for (const lost of ["risk", "money"]) {
      const c = chain(); c.lose(lost); const r = await settle(launchAndOpenFlow(c.page("A"), inputs, { lpAmount: 1_000n * U }, { read: c.read })); c.lose(null);
      const u = (r as { e: { unopened: { market: PublicKey; record: PublicKey } } }).e.unopened;
      await openTradingFlow(c.page("A again"), { ...u, creator, lpAmount: 1_000n * U }, { read: c.read }); expect(c.paid()).toBe(ONCE); expect(c.cfgs()).toHaveLength(1);
    }
  });
});
it("the claims are what stops the second payment: on a chain that ignores them, two pages pay twice", async () => {
  const c = chain({ claims: false }), a = args(); let open!: () => void; const both = new Promise<void>((r) => { open = r; }); let waiting = 0;
  const page = (n: string) => settle(openTradingFlow(c.page(n, async (i) => { if (i === 1) { if (++waiting === 2) open(); await both; } }), a, { read: c.read }));
  await Promise.all([page("A"), page("B")]); expect(c.cfgs()).toHaveLength(2);
});
