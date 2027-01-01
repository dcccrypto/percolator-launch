// @vitest-environment node
/**
 * From "the price is there" to the wallet's window: how long the page waits for the chain, in made time. Every call of the made chain takes R. The real flow, plans, batch signing and lib/tx;
 * a browser with locks of its own. Its lists come as through the app's RPC proxy (lib/engine/lean-gpa-programs.ts): one that is not empty is kept 15 s for the same question, and a slot the
 * list's node has not reached is refused.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
const h = vi.hoisted(() => ({ env: null as unknown, live: false, byData: new Map<string, unknown>() }));
vi.mock("@/lib/config", async (o) => ({ ...(await o<object>()), getConfig: () => ({ network: "devnet", rpcUrl: "https://api.devnet.solana.com" }), getNetwork: () => "devnet" }));
vi.mock("@percolator/lean", async (o) => { const m = await o<{ companions: Record<string, object> }>(), of = (b: Uint8Array) => h.byData.get(Buffer.from(b).toString()); return { ...m, parseMarket: of, parseInsPool: of, companions: { ...m.companions, launcher: { ...m.companions.launcher, parseMarketRecord: of }, feedRelay: { ...m.companions.feedRelay, parseRelayCfg: of } } }; });
vi.mock("@/lib/engine/addons/launcher/token-costs", async (o) => ({ ...(await o<object>()), marketCostsMore: () => false }));
vi.mock("@/lib/engine/addons/token-launch/plans", async (o) => ({ ...(await o<object>()), tokenLaunchEnv: async () => h.env }));
vi.mock("@/lib/engine/addons/views/enable", async (o) => ({ ...(await o<object>()), readWalletQuote: async () => 10_000_000_000n, readEnableChain: async () => ({ stage: "ready" }) }));
vi.mock("@/lib/feeds/client", async (o) => ({ ...(await o<object>()), readFeedAccount: () => ({ capUsd: 1_000_000_000n, limPrice: 1_000_000n }), feedIsLive: () => h.live, startsTooLow: () => false }));
import { MAGIC, MODULE_INS_RECEIPT_SIZE, companions } from "@percolator/lean";
import { JUST_OPENED, OPEN_UNTOLD, UNCHECKED, UNKNOWN_FIRST, launchTokenFlow } from "@/lib/engine/addons/token-launch/flow";
import { claimLaunch, keepPending, stoppedOnChain, CLAIM_SETTLE_MS } from "@/lib/engine/addons/token-launch/state";
import { DEFAULT_BUFFER, DEFAULT_LIQUIDITY } from "@/lib/engine/addons/token-launch/terms";

const R = 1_000, KEPT_MS = 15_000, k = () => Keypair.generate().publicKey;
const slotNow = () => Math.floor(Date.now() / 400);
type Row = { pubkey: PublicKey; account: { data: Buffer; owner: PublicKey } };
const locks = () => { const held = new Set<string>(); return { request: async (n: string, _o: unknown, f: (l: unknown) => Promise<void>) => { if (held.has(n)) return f(null); held.add(n); try { await f({}); } finally { held.delete(n); } } }; };
beforeEach(() => { vi.useFakeTimers(); vi.stubGlobal("navigator", { locks: locks() }); h.live = false; h.byData.clear(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

/** the launcher's records of one wallet; `stage` of each: priced and live, or with its market ended */
function records(creator: PublicKey, cfg: PublicKey, feedRelay: PublicKey, feed: PublicKey) {
  const rows: { pubkey: PublicKey; account: { data: Buffer; owner: PublicKey } }[] = [], accounts = new Map<string, { data: Buffer; owner: PublicKey }>(), core = k(), launcher = k();
  const put = (at: PublicKey, owner: PublicKey, value: unknown) => { const data = Buffer.from(at.toBase58()); h.byData.set(data.toString(), value); accounts.set(at.toBase58(), { data, owner }); return data; };
  const add = (stage: "priced" | "ended") => {
    const record = k(), market = k(), relay = k();
    const data = put(record, launcher, { creator, cfg, market, adapterCfg: relay, oracleClass: companions.launcher.ORACLE_CLASS.feedRelay });
    if (stage === "priced") { put(market, core, { status: 0, maxOi: 1n }); put(relay, feedRelay, { sourceAccount: feed }); }
    rows.push({ pubkey: record, account: { data, owner: launcher } }); return { record, market, relay };
  };
  return { rows, accounts, launcher, add, put };
}

function world() {
  const me = k(), cfg = k(), pushFeed = k(), feed = k(), feedRelay = k(), m = new Map<string, string>(), recs = records(me, cfg, feedRelay, feed);
  const calls: string[] = [], said: string[] = [], seen = { price: 0, wallet: 0 }, atEnd = { said: 0, calls: 0 }, fail = new Map<string, () => unknown>();
  let inFlight = 0, most = 0;
  const call = async <T>(what: string, answer: () => T): Promise<T> => {
    calls.push(what); most = Math.max(most, ++inFlight);
    await new Promise((r) => setTimeout(r, R)); inFlight--;
    const no = fail.get(what); if (no) throw no(); return answer();
  };
  const account = (a: PublicKey) => (a.equals(feed) ? { owner: pushFeed, data: Buffer.alloc(8), lamports: 1 } : recs.accounts.get(a.toBase58()) ?? null);
  const receipts: Row[] = [], kept = new Map<string, { at: number; rows: Row[] }>(), node = { behind: 0 };
  const listed = (program: PublicKey, o?: { minContextSlot?: number }): Row[] => {
    const question = `${program.toBase58()}:${JSON.stringify(o)}`, hit = kept.get(question);
    if (hit && Date.now() - hit.at < KEPT_MS) return hit.rows;
    if ((o?.minContextSlot ?? 0) > slotNow() - node.behind) throw Object.assign(new Error("failed to get accounts owned by program: Minimum context slot has not been reached"), { code: -32016 });
    const rows = [...(program.equals(recs.launcher) ? recs.rows : receipts)];
    if (rows.length) kept.set(question, { at: Date.now(), rows });
    return rows;
  };
  const conn = {
    rpcEndpoint: "https://api.devnet.solana.com",
    getGenesisHash: () => call("genesis", () => "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"), getRecentPrioritizationFees: () => call("fee", () => []), getSlot: () => call("slot", slotNow), getBlockTime: () => call("blockTime", () => Math.floor(Date.now() / 1000)),
    getBlockHeight: () => call("height", () => 1), getBalance: () => call("balance", () => 5e9), getMinimumBalanceForRentExemption: (n: number) => call("rent", () => (n + 128) * 3_000), getLatestBlockhash: () => call("blockhash", () => ({ blockhash: k().toBase58(), lastValidBlockHeight: 151 })),
    getAccountInfo: (a: PublicKey) => call("account", () => { if (a.equals(feed) && h.live && !seen.price) seen.price = Date.now(); return account(a); }), getMultipleAccountsInfo: (as: PublicKey[]) => call("accounts", () => as.map(account)),
    getProgramAccounts: (program: PublicKey, o?: { minContextSlot?: number }) => call(program.equals(recs.launcher) ? "scan" : "receipts", () => listed(program, o)), simulateTransaction: () => call("simulate", () => ({ value: { err: null, logs: [] } })),
  };
  const dex = k(), percolator = k(), insuranceModule = k(), quoteMint = k(), relayRoot = k();
  h.env = { launcher: recs.launcher, cfgKey: cfg, cfg: { bufCooldown: 1n, bufDelay: 1n }, percolator, dex, quoteMint, vault: k(), insuranceModule, feedRelay, relayRoot, pushSet: k(), pushFeed, registrar: k() };
  const ctx = { conn, lean: { isTransientError: () => false, explainError: String, client: { deposit: async () => [] }, deployment: { programs: { percolator, insuranceModule }, dex, quoteMint } }, dep: { launcher: { cfg, program: recs.launcher }, feedRelay, risk: { program: k() } } };
  const store = { get: (x: string) => m.get(x) ?? null, set: (x: string, v: string) => void m.set(x, v), remove: (x: string) => void m.delete(x) };
  const press = () => launchTokenFlow({ ctx, store, onStatus: (s: string) => said.push(s),
    wallet: { publicKey: me, signTransaction: async (t: unknown) => t, signAllTransactions: async () => { seen.wallet = Date.now(); throw new Error("User rejected the request."); } },
    feed: async () => ({ status: "ready", feed: feed.toBase58(), oiCapUsd: 5000, lamports: 0, spreadBps: 100, flags: [] }) } as never,
    { mint: k().toBase58(), symbol: "X", choices: { spreadBps: 100n, lpAmount: DEFAULT_LIQUIDITY, bufAmount: DEFAULT_BUFFER } }).then(() => "ok", (e: Error) => e.message).finally(() => Object.assign(atEnd, { said: said.length, calls: calls.length }));
  const run = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); };
  /** the press, with the price coming while the page looks for it; `atPrice`: what else changes then */
  const launch = async (atPrice: () => void = () => {}) => { const out = press(); await run(8 * R); atPrice(); h.live = true; await run(60 * R); return out; };
  /** from now on a read of an account that is not there fails: once the price is seen, that is the relay's, which one of the transactions is made from */
  const failNothing = (why: string) => { const was = conn.getAccountInfo; conn.getAccountInfo = async (a: PublicKey) => { const got = await was(a); if (!got) throw new Error(why); return got; }; };
  /** a part of this wallet's in the loss buffer of `market`: its receipt in the insurance module's list, and the pool it names */
  const stake = (market: PublicKey) => {
    const pool = k(), data = Buffer.alloc(MODULE_INS_RECEIPT_SIZE);
    recs.put(pool, insuranceModule, { market });
    data.writeUInt32LE(MAGIC.INS_RECEIPT, 0); data.writeBigUInt64LE(1n, 8); pool.toBuffer().copy(data, 16); me.toBuffer().copy(data, 48);
    receipts.push({ pubkey: k(), account: { data, owner: insuranceModule } });
  };
  return { me, cfg, ctx, recs, calls, said, seen, atEnd, fail, failNothing, store: m, notes: store, node, stake, launch, most: () => most };
}

describe("from the price to the wallet's window", () => {
  it("the page waits for the chain twice, one wait after the other", async () => {
    const w = world();
    expect(await w.launch()).toMatch(/rejected/);
    expect(w.seen.wallet - w.seen.price).toBe(2 * R);
  });
  it("a look that says no still ends the press before the wallet and before anything is written down", async () => {
    const w = world();
    expect(await w.launch(() => { w.recs.add("priced"); })).toBe(JUST_OPENED);
    expect(w.seen.wallet).toBe(0);
    expect([...w.store.keys()].filter((x) => x.startsWith("percolator:token-launch"))).toEqual([]);
  });
  it("... also when a read for the transactions has failed by then: its no is the one that is said", async () => {
    const w = world();
    expect(await w.launch(() => { w.recs.add("priced"); w.failNothing("boom"); })).toBe(JUST_OPENED);
    expect(w.seen.wallet).toBe(0);
  });
  it("... and what was being read for the transactions is not asked again, and nothing more is said, after that no", async () => {
    const w = world();
    expect(await w.launch(() => { w.recs.add("priced"); w.failNothing("429 Too Many Requests"); })).toBe(JUST_OPENED);
    expect(w.said).toContain("The network is busy. Trying again…"); // it was being asked again when the look said no
    expect({ said: w.said.length, calls: w.calls.length }).toEqual(w.atEnd); // the run above went on long past every one of its pauses
  });
});

/** a list is not empty for a wallet that has launched before, and then the proxy keeps it */
describe("the lists of a press's looks", () => {
  const notes = (w: ReturnType<typeof world>) => [...w.store.keys()].filter((x) => x.startsWith("percolator:token-launch"));
  const scans = (w: ReturnType<typeof world>) => w.calls.filter((c) => c === "scan").length;
  it("after the price, the launcher's records are those of that moment", async () => {
    const w = world(); w.recs.add("ended");
    expect(await w.launch(() => { w.recs.add("priced"); })).toBe(JUST_OPENED);
    expect(w.seen.wallet).toBe(0);
    expect(notes(w)).toEqual([]);
  });
  it("... and so are the wallet's receipts", async () => {
    const w = world(); w.stake(k());
    const made = w.recs.add("priced"); w.recs.accounts.delete(made.relay.toBase58()); // a market without a price: its relay account is not there
    expect(await w.launch(() => { w.stake(made.market); })).toBe(OPEN_UNTOLD);
    expect(w.seen.wallet).toBe(0);
    expect(notes(w)).toEqual([]);
  });
  it("at the press they are those of the press: a market that is there then is not new after the price", async () => {
    const w = world(); w.recs.add("ended");
    const before = stoppedOnChain(w.ctx as never, w.me); await vi.advanceTimersByTimeAsync(3 * R); await before; // somebody asked for the list a moment ago
    w.recs.add("priced");
    expect(await w.launch()).toMatch(/rejected/);
  });
  it("a node that has not reached the slot is asked again", async () => {
    const w = world(); w.recs.add("ended");
    expect(await w.launch(() => { w.node.behind = 10; w.recs.add("priced"); })).toBe(JUST_OPENED);
    expect(w.seen.wallet).toBe(0);
  });
  it("one that does not reach it is asked 40 times, and then the press says that it could not check", async () => {
    const w = world(); w.recs.add("ended");
    expect(await w.launch(() => { w.node.behind = 100_000; })).toBe(UNCHECKED);
    expect(scans(w)).toBe(1 + 40);
    expect(w.seen.wallet).toBe(0);
    expect(notes(w)).toEqual([]);
  });
  it("a list that is refused once because the node is busy is asked again", async () => {
    const w = world(); w.recs.add("ended");
    expect(await w.launch(() => { w.fail.set("scan", () => { w.fail.delete("scan"); return new Error("429 Too Many Requests"); }); })).toMatch(/rejected/);
    expect(w.said).toContain("The network is busy. Trying again…");
  });
  it("a slot that cannot be read at the press is no 'none' either", async () => {
    const w = world(); w.recs.add("ended"); w.fail.set("slot", () => new Error("503"));
    expect(await w.launch()).toBe(UNCHECKED);
    expect(w.seen.wallet).toBe(0);
  });
  it("a launch that another tab wrote down during the wait stops the press before the wallet", async () => {
    const w = world();
    const theirs = () => keepPending(w.notes, [w.cfg], w.me, { record: k().toBase58(), market: k().toBase58(), mint: k().toBase58(), symbol: "X", relay: Array.from({ length: 32 }, () => 1), at: Date.now(), until: 1_000_000 });
    expect(await w.launch(theirs)).toBe(UNKNOWN_FIRST);
    expect(w.seen.wallet).toBe(0);
  });
});

describe("the launches of this wallet that stopped", () => {
  const look = async (w: ReturnType<typeof world>) => { const from = Date.now(); let took = 0; const out = stoppedOnChain(w.ctx as never, w.me).then((x) => { took = Date.now() - from; return x; }, (e: Error) => { took = Date.now() - from; return e.message; }); await vi.advanceTimersByTimeAsync(100 * R); return { got: await out, took }; };
  it("are read side by side, a few at a time, and come in the order of the list", async () => {
    const w = world(), made = Array.from({ length: 10 }, () => w.recs.add("priced"));
    const { got, took } = await look(w);
    expect((got as { record: PublicKey }[]).map((x) => x.record.toBase58())).toEqual(made.map((x) => x.record.toBase58()));
    expect(took).toBe(R + 3 * 2 * R); // the list; then three turns of a record and its accounts
    expect(w.most()).toBe(4);
  });
  it("nothing is searched for in a market that has ended: it is not in the answer", async () => {
    const w = world(); w.recs.add("ended"); const live = w.recs.add("priced"); w.recs.add("ended");
    const { got, took } = await look(w);
    expect((got as { record: PublicKey }[]).map((x) => x.record.toBase58())).toEqual([live.record.toBase58()]);
    expect(w.calls.filter((c) => c === "receipts")).toEqual([]);
    expect(took).toBe(3 * R);
  });
  it("one that cannot be read is no 'none'", async () => {
    const w = world(); w.recs.add("priced"); w.recs.add("priced"); w.fail.set("accounts", () => new Error("503"));
    expect((await look(w)).got).toBe("503");
  });
});

describe("the claim of a launch", () => {
  const store = () => { const m = new Map<string, string>(); return { get: (x: string) => m.get(x) ?? null, set: (x: string, v: string) => void m.set(x, v), remove: (x: string) => void m.delete(x) }; };
  it("with the browser's lock held there is no pause; without one the pause stays", async () => {
    const waited: number[] = [], sleep = async (ms: number) => { waited.push(ms); };
    expect(await claimLaunch(store(), k(), "m", () => 0, sleep, locks() as never)).toBeTruthy(); expect(waited).toEqual([]);
    expect(await claimLaunch(store(), k(), "m", () => 0, sleep, null)).toBeTruthy(); expect(waited).toEqual([CLAIM_SETTLE_MS]);
  });
});
