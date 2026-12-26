// @vitest-environment node
/**
 * Finishing a market's opening and adding liquidity to it, against a small chain that remembers markets, controllers and the creator's USDC. Real flows, real lib/tx.ts, real wallet signatures.
 * Rule under test: whatever the network answers, the money is paid once. (The launch itself: token-launch-*.it.test.ts.)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, SendTransactionError, Transaction, TransactionInstruction, type Connection } from "@solana/web3.js";
import { MAGIC, MARKET_SIZE, STATUS, companions } from "@percolator/lean";
import bs58 from "bs58";
const L = companions.launcher;
const h = vi.hoisted(() => ({ world: null as unknown as World }));
vi.mock("@/lib/config", async (orig) => ({ ...(await orig<object>()), getConfig: () => ({ network: "devnet", rpcUrl: "https://api.devnet.solana.com" }), getNetwork: () => "devnet" }));
const K = vi.hoisted(() => ({ core: "", rc: "", launch: "" }));
import { MARKET_CLOSED, MIN_LIQUIDITY, openTradingFlow, tradingStateOf, type EnableChain } from "@/lib/engine/addons/views/enable";
import { friendlyRpcError } from "@/lib/engine/friendly-error";

type Fault = "ok" | "429" | "exp" | "502landed" | "502lost" | "lost" | "landedUnseen" | "lag" | "refused";
interface Mkt { priced: boolean; cfg: boolean; lp: bigint; record: string; status: number; gone?: boolean }
interface World { markets: Map<string, Mkt>; usdc: bigint; done: Map<string, unknown>; bh: Map<string, number>; faults: Fault[]; posts: number; approvals: number; unseenUntil: number; hidden: Set<string>; refill: bigint; sol: number; sent: string[] }
K.core = Keypair.generate().publicKey.toBase58(); K.rc = Keypair.generate().publicKey.toBase58(); K.launch = Keypair.generate().publicKey.toBase58();
const core = new PublicKey(K.core), rc = new PublicKey(K.rc), dex = Keypair.generate().publicKey, mint = Keypair.generate().publicKey;
const LP = 1_000_000_000n, height = () => Math.floor(Date.now() / 400);
const pf = (w: string) => new SendTransactionError({ action: "send", signature: "", transactionMessage: `Transaction simulation failed: ${w}`, logs: [] });
function apply(w: World, tx: Transaction, commit: boolean): string | null {
  for (const i of tx.instructions) if (i.programId.equals(new PublicKey(K.launch))) {
    const id = i.keys[0].pubkey.toBase58(), m = w.markets.get(id);
    if (i.data[0] === 1) { if (m) return "Allocate: account already in use"; if (commit) w.markets.set(id, { priced: false, cfg: false, lp: 0n, record: i.keys[1].pubkey.toBase58(), status: STATUS.ACTIVE }); }
    else { if (!m || m.gone || m.status !== STATUS.ACTIVE) return "custom program error: 0x3cc"; if (m.priced) return "Allocate: account already in use"; if (commit) m.priced = true; }
  }
  const init = tx.instructions.find((i) => i.programId.equals(rc) && i.data.length > 100), dep = tx.instructions.find((i) => i.programId.equals(core) && i.data[0] === 6 && i.data.length === 9);
  if (init) { const id = init.keys.map((k) => k.pubkey.toBase58()).find((x) => w.markets.has(x)), m = id && w.markets.get(id); if (!m || !m.priced || m.status !== STATUS.ACTIVE) return "custom program error: 0x6a"; if (m.cfg) return "custom program error: 0x40e"; if (!dep) return "no deposit"; const a = Buffer.from(dep.data).readBigUInt64LE(1); if (w.usdc < a) return "custom program error: 0x1"; if (commit) { m.cfg = true; m.lp += a; w.usdc -= a; } }
  else if (dep) { const a = Buffer.from(dep.data).readBigUInt64LE(1); if (w.usdc < a) return "custom program error: 0x1"; if (commit) { w.usdc -= a; w.refill += a; [...w.markets.values()][0].lp += a; } }
  return null;
}
const BH = new Map<string, number>(); // one chain clock for all cases: lib/tx.ts keeps a blockhash cache across them
const kp = Keypair.generate();
function setup(faults: Fault[], decline: number, together: boolean) {
  const w: World = { markets: new Map(), usdc: 10n * LP, done: new Map(), bh: BH, faults, posts: 0, approvals: 0, unseenUntil: 0, hidden: new Set(), refill: 0n, sol: 1e9, sent: [] }; h.world = w;
  const account = (a: PublicKey) => {
    const id = a.toBase58(), m = w.markets.get(id), of = [...w.markets.entries()].find(([, x]) => x.record === id);
    if (m && !m.gone) { const b = Buffer.alloc(MARKET_SIZE); b.writeUInt32LE(MAGIC.MARKET, 0); b[4] = m.status; return { data: b, owner: core, lamports: 1, executable: false }; }
    if (of) { const b = Buffer.alloc(L.MARKET_RECORD_SIZE); b.writeUInt32LE(0x524d4c50, 0); b[5] = of[1].priced ? 2 : 0; new PublicKey(of[0]).toBuffer().copy(b, 40); kp.publicKey.toBuffer().copy(b, 72); return { data: b, owner: new PublicKey(K.launch), lamports: 1, executable: false }; }
    return null;
  };
  const conn = {
    rpcEndpoint: "https://api.devnet.solana.com", getRecentPrioritizationFees: async () => [], getBalance: async () => w.sol, getSlot: async () => 1, getBlockTime: async () => Math.floor(Date.now() / 1000), getMinimumBalanceForRentExemption: async (n: number) => n * 7,
    getLatestBlockhash: async () => { const b = Keypair.generate().publicKey.toBase58(); w.bh.set(b, height() + 150); return { blockhash: b, lastValidBlockHeight: height() + 150 }; },
    getBlockHeight: async () => height(), isBlockhashValid: async (b: string) => ({ value: height() <= (w.bh.get(b) ?? 0) }), getTokenAccountBalance: async () => ({ value: { amount: String(w.usdc) } }), getAccountInfo: async (a: PublicKey) => account(a), getMultipleAccountsInfo: async (as: PublicKey[]) => as.map(account),
    simulateTransaction: async () => ({ value: { err: null, logs: [], unitsConsumed: 5000 } }),
    sendRawTransaction: async (wire: Uint8Array) => {
      const tx = Transaction.from(Buffer.from(wire)), sig = bs58.encode(tx.signature!), f = w.faults[w.posts++] ?? "ok";
      w.sent.push(sig);
      if (f === "lag") throw pf("Error processing Instruction 3: custom program error: 0x6a"); // the node answering has not seen the transaction before this one
      if (f === "refused") throw pf("Error processing Instruction 3: custom program error: 0x3ff");
      if (f === "429") throw new Error("429 Too Many Requests: busy");
      if (f === "502lost") throw new Error("502 Bad Gateway: ");
      if (w.done.has(sig)) throw pf("This transaction has already been processed");
      if (f === "exp" || height() > (w.bh.get(tx.recentBlockhash!) ?? 0)) throw pf("Blockhash not found");
      const bad = apply(w, tx, false); if (bad) throw pf(`Error processing Instruction 3: ${bad}`);
      if (f === "lost") return sig;
      apply(w, tx, true); w.done.set(sig, null);
      if (f === "502landed") throw new Error("502 Bad Gateway: ");
      if (f === "landedUnseen") w.hidden.add(sig);
      return sig;
    },
    getSignatureStatuses: async ([s]: string[]) => ({ value: [w.done.has(s) && !w.hidden.has(s) ? { confirmationStatus: "confirmed", err: null } : null] }),
  } as unknown as Connection;
  const ask = () => { w.approvals++; if (w.approvals === decline) throw Object.assign(new Error("User rejected the request."), { code: 4001 }); };
  const sign = (t: Transaction) => { t.partialSign(kp); return t; };
  const wallet = { publicKey: kp.publicKey, signTransaction: async (t: Transaction) => { ask(); return sign(t); }, ...(together ? { signAllTransactions: async (ts: Transaction[]) => { ask(); return ts.map(sign); } } : {}) };
  const ctx = { conn, dep: { risk: { program: rc }, launcher: { cfg: new PublicKey(K.launch), program: new PublicKey(K.launch) } }, lean: { deployment: { programs: { percolator: core }, dex, quoteMint: mint }, isTransientError: () => false, explainError: () => "refused",
    client: { deposit: async (a: { portfolio: PublicKey; depositor: PublicKey; sourceToken: PublicKey; amount: bigint }) => { const b = Buffer.alloc(9); b[0] = 6; b.writeBigUInt64LE(a.amount, 1); return [new TransactionInstruction({ programId: core, data: b, keys: [{ pubkey: a.portfolio, isSigner: false, isWritable: true }, { pubkey: a.depositor, isSigner: true, isWritable: true }] })]; } } } };
  const d = { ctx, wallet, onStatus: () => {} } as never;
  const lpAcc = Keypair.generate().publicKey;
  const read = async (_: unknown, m: PublicKey): Promise<EnableChain> => { const x = w.markets.get(m.toBase58()); if (!x) throw new Error("market account not found"); return { ...tradingStateOf({ cfg: x.cfg ? { lpAuth: kp.publicKey } : null, lpEquity: x.lp }), closed: x.status !== STATUS.ACTIVE, cfg: x.cfg ? ({ lpAuth: kp.publicKey, lpPortfolio: lpAcc } as never) : null, cfgAddress: null, market: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n }, walletBalance: w.usdc }; };
  return { w, d, read };
}
async function settle<T>(p: Promise<T>): Promise<{ ok?: T; error?: Error & { unopened?: never; session?: never } }> {
  let o: { ok?: T; error?: never } | undefined; p.then((ok) => { o = { ok }; }, (error) => { o = { error: error as never }; });
  for (let i = 0; i < 4000 && !o; i++) await vi.advanceTimersByTimeAsync(500); if (!o) throw new Error("did not settle"); return o;
}
beforeEach(() => { vi.useFakeTimers(); vi.spyOn(console, "log").mockImplementation(() => {}); vi.spyOn(console, "warn").mockImplementation(() => {}); }); afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
describe("Finish opening", () => {
    it("Finish opening on a market that closed after its price: refused before the wallet, nothing goes in; an open one is left alone", async () => {
      const x = setup([], 0, false), m = Keypair.generate().publicKey, put = (o: Partial<Mkt>) => x.w.markets.set(m.toBase58(), { priced: true, cfg: false, lp: 0n, record: "", status: STATUS.ACTIVE, ...o });
      const go = (refill = false) => settle(openTradingFlow(x.d, { lpAmount: LP, market: m, creator: kp.publicKey, refill }, { read: x.read as never }));
      put({ status: STATUS.WINDDOWN }); expect((await go()).error?.message).toBe(MARKET_CLOSED);
      put({ status: STATUS.WINDDOWN, cfg: true }); expect((await go(true)).error?.message).toBe(MARKET_CLOSED);
      put({ cfg: true, lp: LP }); expect((await go()).error).toBeUndefined();
      expect([x.w.approvals, x.w.usdc]).toEqual([0, 10n * LP]);
    });
});

describe("Add liquidity on an emptied market", () => {
  const start = async (faults: Fault[], lp = 0n) => {
    const x = setup(faults, 0, false), m = Keypair.generate().publicKey;
    x.w.markets.set(m.toBase58(), { priced: true, cfg: true, lp, record: "", status: STATUS.ACTIVE });
    return { x, press: () => settle(openTradingFlow(x.d, { lpAmount: LP, market: m, creator: kp.publicKey, refill: true }, { read: x.read as never })) };
  };
  it.each([[["429", "429", "429", "429", "429"]], [["429", "exp"]], [["429"]], [["502landed"]], [["502lost"]], [["lost"]], [["landedUnseen"]], [["exp"]]] as [Fault[]][])("first answer %s: paid once, also when it is pressed again at once and after 3 minutes", async (f) => {
    const { x, press } = await start(f);
    await press(); await press();
    await vi.advanceTimersByTimeAsync(180_000); await press();
    expect(x.w.refill).toBe(LP);
  });
  it("a deposit the busy network did not take: the text says how long to wait, and the wait is what it says", async () => {
    const { x, press } = await start(Array(12).fill("429") as Fault[]), r = await press();
    expect(friendlyRpcError(r.error)).toMatch(/Wait 3 minutes, then press again/);
    expect((await press()).error?.message).toMatch(/not confirmed yet/);
    expect(x.w.approvals).toBe(1);
    x.w.faults = []; await vi.advanceTimersByTimeAsync(180_000);
    expect((await press()).error).toBeUndefined();
    expect([x.w.approvals, x.w.refill]).toEqual([2, LP]);
  });
  it("dust from a stranger does not make an emptied market read as open", async () => {
    for (const dust of [1n, MIN_LIQUIDITY - 1n]) {
      const { x, press } = await start([], dust);
      expect((await press()).error).toBeUndefined();
      expect(x.w.refill).toBe(LP);
    }
    const { x, press } = await start([], MIN_LIQUIDITY); await press();
    expect(x.w.refill).toBe(0n); // that is liquidity: left alone
  });
});
