// @vitest-environment node
/**
 * What a press of Finish opening does from every state others can put the accounts in, through the app's REAL reader (readEnableChain) on account bytes (council ui-launch-open-r2).
 * Anyone can create the two settlement accounts, send USDC into any of the three accounts and send lamports to the claim address; none of it may make the creator pay twice,
 * pay less than they chose, or call the market open. The chain applies the transactions as the programs do.
 */
import { it, expect, vi, beforeEach } from "vitest";
import { Keypair, PublicKey, SendTransactionError, SystemInstruction, SystemProgram, Transaction, TransactionInstruction } from "@solana/web3.js";
import * as LEAN from "@percolator/lean";
import { companions } from "@percolator/lean";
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
import { EMPTY_BELOW, enableTradingFlow, onceAddress, readEnableChain, tradingStateOf } from "@/lib/engine/addons/views/enable";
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
  const dust = new Set<string>();
  const acct = (x: PublicKey): { data: Buffer; owner: PublicKey; lamports: number } | null => {
    const s = x.toBase58(), c = st.cfgs.find((y) => y.address.equals(x));
    if (c) { const b = Buffer.alloc(552); b.writeUInt32LE(0x43524c50, 0); b[7] = 6; P.percolator.toBuffer().copy(b, 8); P.dex.toBuffer().copy(b, 40); c.market.toBuffer().copy(b, 72); c.lp.toBuffer().copy(b, 104); c.lpAuth.toBuffer().copy(b, 168); b.writeBigUInt64LE(c.t0Slot, 352); c.rxLong.toBuffer().copy(b, 464); c.rxShort.toBuffer().copy(b, 504); return { data: b, owner: P.rc, lamports: 1 }; }
    if (st.cfgs.some((y) => [y.lp, y.rxLong, y.rxShort].some((z) => z.equals(x)))) { const b = Buffer.alloc(LEAN.PORTFOLIO_SIZE); b.writeUInt32LE(LEAN.MAGIC.PORTFOLIO, 0); b.writeBigUInt64LE(st.cap.get(s) ?? 0n, LEAN.PflOff.capital); return { data: b, owner: P.percolator, lamports: 1 }; }
    if (mkts.has(s)) { const b = Buffer.alloc(LEAN.MARKET_SIZE); b.writeUInt32LE(LEAN.MAGIC.MARKET, 0); b.writeBigUInt64LE(DEFAULT_LAUNCH.imBps, LEAN.MktOff.imBps); b.writeBigUInt64LE(DEFAULT_LAUNCH.mmBps, LEAN.MktOff.mmBps); b.writeBigUInt64LE(DEFAULT_LAUNCH.tradeFeeBps, LEAN.MktOff.tradeFeeBps); return { data: b, owner: P.percolator, lamports: 1 }; }
    if (st.accts.has(s)) return { data: Buffer.alloc(1), owner: SystemProgram.programId, lamports: 897_840 }; // a claim that ran: 1 byte
    if (dust.has(s)) return { data: Buffer.alloc(0), owner: SystemProgram.programId, lamports: 890_880 };      // a plain transfer from anyone: 0 bytes
    return null;
  };
  const mkts = new Set<string>();
  const conn = {
    rpcEndpoint: "http://fake", commitment: "confirmed", getMinimumBalanceForRentExemption: async (n: number) => 1000 + n, getBalance: async () => 90_000_000, getBalanceAndContext: async () => ({ context: { slot: 1 }, value: 90_000_000 }),
    getTokenAccountBalance: async () => ({ value: { amount: String(st.usdc) } }), getRecentPrioritizationFees: async () => [], getSlot: async () => 1, getBlockTime: async () => Math.floor(Date.now() / 1000), getGenesisHash: async () => "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
    getMultipleAccountsInfo: async (a: PublicKey[]) => a.map((x) => acct(x)), getAccountInfo: async (x: PublicKey) => acct(x), getProgramAccounts: async () => st.cfgs.map((c) => ({ pubkey: c.address, account: acct(c.address) })), getLatestBlockhash: async () => ({ blockhash: new PublicKey(Buffer.alloc(32, ++bh)).toBase58(), lastValidBlockHeight: 100 }),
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
  /** a page (tab / device): own memory, same wallet; `approve(n)` runs while its nth prompt is open */
  const page = (name: string, approve: (n: number, kinds: string[]) => Promise<void> | void = () => {}) => {
    let n = 0;
    const sign = async (t: Transaction[]) => { log.push(`${name}: prompt [${t.map(kindOf)}]`); await approve(++n, t.map(kindOf)); t.forEach((x) => x.partialSign(me)); return t; };
    return { ctx: { conn, dep: { risk: { program: P.rc, get cfgs() { return [...st.cfgs].sort((a, b) => Number(a.t0Slot - b.t0Slot)).slice(0, 1).map((c) => c.address); } } }, lean: { isTransientError: () => false, explainError: (e: unknown) => String((e as Error).message ?? e), deployment: { programs: { percolator: P.percolator }, dex: P.dex, quoteMint: P.mint }, client: { deposit: async (a: { portfolio: PublicKey; amount: bigint }) => [depositIx(a.portfolio, a.amount)] } } },
      wallet: { publicKey: creator, signTransaction: async (t: Transaction) => (await sign([t]))[0], signAllTransactions: sign }, sleep: async () => {} } as unknown as OpenDeps;
  };
  return { market: (m: PublicKey) => { mkts.add(m.toBase58()); }, dust: (a: PublicKey) => { dust.add(a.toBase58()); }, seed: (market: PublicKey, o: { rx?: number; lp?: bigint; rxCap?: bigint }) => { const c: Cfg = { address: k(), market, lp: k(), rxLong: PublicKey.default, rxShort: PublicKey.default, lpAuth: creator, t0Slot: ++slot }; if ((o.rx ?? 0) > 0) c.rxLong = k(); if ((o.rx ?? 0) > 1) c.rxShort = k(); st.cfgs.push(c); if (o.lp) st.cap.set(c.lp.toBase58(), o.lp); if (o.rxCap) { st.cap.set(c.rxLong.toBase58(), o.rxCap); st.cap.set(c.rxShort.toBase58(), o.rxCap); } return c; }, page, log, snap: () => st, paid: () => 5_000n * U - st.usdc, cfgs: () => st.cfgs, outsiderRx: () => { st.cfgs[0].rxLong = k(); log.push("OUTSIDER InitReceiver side 1 (op 12, anyone)"); }, dustLp: () => { st.cap.set(st.cfgs[0].lp.toBase58(), 1n); }, lose: (x: string | null) => { loseConfirmation = x; }, onLand: (f: typeof onLand) => { onLand = f; }, hold: (f: typeof hold) => { hold = f; }, addCfg: (market: PublicKey) => { const lp = k(); st.cfgs.push({ address: k(), market, lp, rxLong: PublicKey.default, rxShort: PublicKey.default, lpAuth: creator, t0Slot: 0n }); return lp; }, has: (a: PublicKey) => st.accts.has(a.toBase58()), withdrawAll: () => { for (const c of st.cfgs) { st.usdc += st.cap.get(c.lp.toBase58()) ?? 0n; st.cap.set(c.lp.toBase58(), 0n); } } };
}
const args = () => ({ market: k(), creator, record: k(), lpAmount: 1_000n * U });
const ONCE = 1_010n * U;
beforeEach(() => { vi.spyOn(console, "info").mockImplementation(() => {}); CONFIRMATION_POLL.maxMs = 300; });
const settle = <T,>(p: Promise<T>) => p.then((v) => ({ ok: true as const, v }), (e) => ({ ok: false as const, e }));
type C = ReturnType<typeof chain>;
type Cap = { lp: bigint; long: bigint; short: bigint };
const caps = (c: C, m: PublicKey): Cap[] => c.cfgs().filter((x) => x.market.equals(m)).map((x) => { const v = (p: PublicKey) => c.snap().cap.get(p.toBase58()) ?? 0n; return { lp: v(x.lp), long: v(x.rxLong), short: v(x.rxShort) }; });
const dusted = async (c: C, m: PublicKey) => { for (const n of [0, 1]) c.dust(await onceAddress(creator, m, "liquidity", n)); };
const STATES: [string, (c: C, m: PublicKey) => Promise<void> | void][] = [
  ["nothing of the opening is there", () => {}],
  ["the risk controller only", (c, m) => { c.seed(m, {}); }],
  ["a stranger made one settlement account", (c, m) => { c.seed(m, { rx: 1 }); }],
  ["a stranger made both settlement accounts", (c, m) => { c.seed(m, { rx: 2 }); }],
  ["both, and 1 atom in the liquidity account", (c, m) => { c.seed(m, { rx: 2, lp: 1n }); }],
  ["both, and 1 atom in each of the three accounts", (c, m) => { c.seed(m, { rx: 2, lp: 1n, rxCap: 1n }); }],
  ["both, and 1 atom in each settlement account", (c, m) => { c.seed(m, { rx: 2, rxCap: 1n }); }],
  ["both, and 1 USDC in the liquidity account", (c, m) => { c.seed(m, { rx: 2, lp: U }); }],
];
const press = (c: C, a: ReturnType<typeof args>, name: string, flow = openTradingFlow, gate?: (n: number) => Promise<void>) => settle(flow(c.page(name, gate), a, { read: readEnableChain }));
const twoTabs = (c: C, a: ReturnType<typeof args>, flow = openTradingFlow) => {
  let n = 0, open!: () => void; const both = new Promise<void>((r) => { open = r; });
  const gate = async (i: number) => { if (i === 1) { if (++n === 2) open(); await Promise.race([both, new Promise((r) => setTimeout(r, 300))]); } };
  return Promise.all([press(c, a, "A", flow, gate), press(c, a, "B", flow, gate)]);
};
const others = (c: C, m: PublicKey) => caps(c, m).reduce((s, x) => s + x.lp + x.long + x.short, 0n); // what is in the accounts before the creator pays

for (const [fname, flow] of [["2 approvals", openTradingFlow], ["step by step", enableTradingFlow]] as const) for (const lamports of [false, true]) for (const [name, make] of STATES)
  it(`${fname} | ${name}${lamports ? " | lamports at the claim address" : ""}: the chosen liquidity goes in once, and both settlement accounts get theirs`, async () => {
    const start = async () => { const c = chain(), a = args(); c.market(a.market); await make(c, a.market); if (lamports) await dusted(c, a.market); return { c, a, was: others(c, a.market) }; };
    const good = (c: C, m: PublicKey) => { expect(c.paid()).toBe(ONCE); expect(caps(c, m)).toHaveLength(1); const [x] = caps(c, m); expect(x.lp).toBeGreaterThanOrEqual(1_000n * U); expect(x.long).toBeGreaterThanOrEqual(5n * U); expect(x.short).toBeGreaterThanOrEqual(5n * U); };
    { const { c, a } = await start(), r = await press(c, a, "A", flow); expect(r.ok && r.v.state.stage).toBe("ready"); good(c, a.market); const before = c.paid(); expect((await press(c, a, "again", flow)).ok).toBe(true); expect(c.paid()).toBe(before); }
    { const { c, a } = await start(); await twoTabs(c, a, flow); good(c, a.market); }
    { // the money is on its way, the page is reloaded and pressed again, and then everything lands
      const { c, a } = await start(); let land: (() => void) | null = null; c.hold((kind, l) => { if (kind !== "money" || land) return false; land = l; return true; });
      await press(c, a, "A", flow); await press(c, a, "reloaded", flow); land!(); good(c, a.market);
    }
  }, 30_000);

it("less than 1 USDC of liquidity is refused before any approval: such a market would not count as open", async () => {
  const c = chain(), a = { ...args(), lpAmount: U - 1n }; c.market(a.market);
  const r = await press(c, a, "A"); expect(r.ok).toBe(false); if (!r.ok) expect((r.e as Error).message).toMatch(/at least/); expect(c.log).toEqual([]);
});
it("all liquidity taken out, then added again from two tabs at once: added once", async () => {
  const c = chain(), a = args(); c.market(a.market); await press(c, a, "A");
  for (let i = 0; i < 2; i++) { c.withdrawAll(); const before = c.paid(); await twoTabs(c, a); expect(c.paid() - before, `time ${i + 1}`).toBe(1_000n * U); }
});
it("the signed liquidity lands late, after another tab opened the market and the creator took everything out: refused", async () => {
  const c = chain(), a = args(); c.market(a.market); let land: (() => void) | null = null; c.hold((kind, l) => { if (kind !== "money" || land) return false; land = l; return true; });
  await press(c, a, "A"); await press(c, a, "B"); c.withdrawAll(); const before = c.paid(); land!(); expect(c.paid()).toBe(before);
});
it("a new launch, and an older tab (no claims) sets up a risk controller between the price step and ours: the money goes into the market's own controller, once", async () => {
  const c = chain(); let mkt!: PublicKey, rec!: PublicKey, hit = false;
  const store = { get: () => null, set: (_: string, v: string) => { try { const e = JSON.parse(v); if (e.market) { mkt = new PublicKey(e.market); rec = new PublicKey(e.record); c.market(mkt); } } catch { /* not a launch */ } }, remove: () => {} };
  c.onLand((x) => { if (x === "price" && !hit) { hit = true; c.seed(mkt, {}); } });
  await settle(launchAndOpenFlow(c.page("create"), inputs, { lpAmount: 1_000n * U }, { read: readEnableChain, store }));
  await press(c, { market: mkt, record: rec, creator, lpAmount: 1_000n * U }, "again");
  expect(c.paid()).toBe(ONCE); expect(caps(c, mkt)[0].lp).toBe(1_000n * U); // [0] = the earlier one, which the app selects
});
it("a market people hold positions on stays open when its accounts run low, so they can close; one nobody trades on through the controller does not count as open", () => {
  const cfg = { rxLong: k(), rxShort: k(), lpAuth: creator }, low = { lpEquity: EMPTY_BELOW - 1n, rx: { long: 1n, short: 1n } };
  expect(tradingStateOf({ cfg: { ...cfg, rcLong: 0n, rcShort: 0n }, ...low }).stage).toBe("no-liquidity");
  expect(tradingStateOf({ cfg: { ...cfg, rcLong: 0n, rcShort: 7n }, ...low }).stage).toBe("ready");
  expect(tradingStateOf({ cfg, lpEquity: EMPTY_BELOW, rx: { long: EMPTY_BELOW, short: EMPTY_BELOW } }).stage).toBe("ready");
});
