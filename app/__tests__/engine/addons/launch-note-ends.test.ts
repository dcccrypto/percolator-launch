// @vitest-environment node
/** The page is closed (reload, tab killed on a phone) while an approval of a launch is open. The note it leaves has an end, can be cleared by hand, and never lets the same money go out twice. */
import { expect, it, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
const k = () => Keypair.generate().publicKey;
const env = { cfgKey: k(), pushFeed: k(), launcher: k(), cfg: {} } as never;
vi.mock("@/lib/engine/addons/token-launch/plans", async (o) => ({ ...(await o<object>()), tokenLaunchEnv: async () => env, rentsAhead: () => {}, ...Object.fromEntries(["planAccounts", "planRehearsal", "planMarket"].map((f) => [f, async () => ({ label: f, signers: [], instructions: [] })])) }));
vi.mock("@/lib/engine/addons/views/enable", async (o) => ({ ...(await o<object>()), readWalletQuote: async () => 10_000_000_000n }));
vi.mock("@/lib/feeds/client", async (o) => ({ ...(await o<object>()), readFeedAccount: () => ({ capUsd: 1_000_000_000n, limPrice: 1_000_000n }), feedIsLive: () => true }));
vi.mock("@/lib/tx", async (o) => ({ ...(await o<object>()), prewarmTxLanding: () => {} }));
import { UNKNOWN_FIRST, forgetLaunch, launchTokenFlow, unfinishedHere } from "@/lib/engine/addons/token-launch/flow";
import { keepPending, pendingLaunches, rentUntil, type PendingLaunch } from "@/lib/engine/addons/token-launch/state";
import { DEFAULT_BUFFER, DEFAULT_LIQUIDITY } from "@/lib/engine/addons/token-launch/terms";
/** one browser, one wallet and a chain on which nothing lands. `ask`: what the wallet does */
function browser(o: { lamports?: number } = {}) {
  const m = new Map<string, string>(), store = { get: (x: string) => m.get(x) ?? null, set: (x: string, v: string) => void m.set(x, v), remove: (x: string) => void m.delete(x) }, e = env as unknown as { cfgKey: PublicKey; pushFeed: PublicKey }, feedKey = k(), me = k();
  const s = { height: 1_000, opened: 0, record: null as PublicKey | null, funded: !o.lamports };
  const conn = { getBlockHeight: async () => s.height, getSlot: async () => s.height, getBalance: async () => 5e9, getAccountInfo: async (a: PublicKey) => (a.equals(feedKey) ? { owner: e.pushFeed, data: Buffer.alloc(8), lamports: 1 } : null), getMultipleAccountsInfo: async (a: PublicKey[]) => a.map(() => null), getProgramAccounts: async () => [] };
  const ctx = { conn, lean: { isTransientError: () => false, explainError: String }, dep: { launcher: { cfg: e.cfgKey, program: k() }, feedRelay: k() } } as never;
  let clock = 0; const feed = async () => ({ status: s.funded ? "active" : "unfunded", feed: feedKey.toBase58(), oiCapUsd: 5000, lamports: s.funded ? 0 : o.lamports, spreadBps: 100, flags: [] });
  const press = (ask: () => Promise<string>, /** the wallet has signed when it stops there */ signs = false) => launchTokenFlow({ ctx, store, wallet: { publicKey: me, signTransaction: async (t: unknown) => t }, sleep: async (ms: number) => { clock += ms; }, now: () => clock, sender: async (x: { wallet: { signTransaction(t: unknown): Promise<unknown> } }) => { s.opened++; if (signs) await x.wallet.signTransaction({}); return ask(); }, feed } as never, { mint: k().toBase58(), symbol: "NEET", choices: { spreadBps: 100n, lpAmount: DEFAULT_LIQUIDITY, bufAmount: DEFAULT_BUFFER } }).then(() => "ok", (x: Error) => x.message);
  return { s, store, ctx, me, feedKey, press, cfg: e.cfgKey, list: () => unfinishedHere({ ctx, store, creator: me } as never), notes: () => pendingLaunches(store, e.cfgKey, me) };
}
const never = () => new Promise<string>(() => {}), declined = async () => { throw new Error("User rejected the request."); };
it("nothing landed: while it still can, nothing new is sent; once the network is past it the note is gone and the next launch starts", async () => {
  const b = browser(); void b.press(never); await vi.waitFor(() => expect(b.notes()[0]?.until).toBe(1_300)); expect(b.s.opened).toBe(1);
  b.s.height = 1_300; expect(await b.list()).toMatchObject([{ unsure: true }]); expect(await b.press(declined)).toBe(UNKNOWN_FIRST); expect(b.s.opened).toBe(1);
  b.s.height = 1_301; expect(await b.list()).toEqual([]); expect(await b.press(declined)).not.toBe(UNKNOWN_FIRST); expect(b.s.opened).toBe(2); expect(b.notes()).toEqual([]);
});
it("a note without an end (the page was gone before the first look, or it is from an older version) gets one at the first sight", async () => {
  const b = browser(), p: PendingLaunch = { record: k().toBase58(), market: k().toBase58(), mint: k().toBase58(), symbol: "X", relay: Array(32).fill(1), at: 0, until: null }; keepPending(b.store, b.cfg, b.me, p);
  b.s.height = 5_000; expect(await b.list()).toMatchObject([{ unsure: true }]); expect(b.notes()[0]!.until).toBe(5_300); expect(await b.press(declined)).toBe(UNKNOWN_FIRST);
  b.s.height = 5_301; expect(await b.press(declined)).not.toBe(UNKNOWN_FIRST); expect(b.s.opened).toBe(1);
});
it("it can be cleared by hand", async () => { const b = browser(); void b.press(never); await vi.waitFor(() => expect(b.notes()).toHaveLength(1)); forgetLaunch({ ctx: b.ctx, store: b.store, creator: b.me } as never, b.notes()[0]!.record); expect(await b.list()).toEqual([]); });
it("an approval that stays open keeps its note alive: it ends that long after the page's last look and not after the first", async () => {
  vi.useFakeTimers(); try { const b = browser(); void b.press(never); await vi.advanceTimersByTimeAsync(10); expect(b.notes()[0]!.until).toBe(1_300); b.s.height = 1_200; await vi.advanceTimersByTimeAsync(20_000); expect(b.notes()[0]!.until).toBe(1_500); } finally { vi.useRealTimers(); }
});
it("the rent of a price feed: a page closed while it is paid does not pay it again until that payment can no longer land", async () => {
  const b = browser({ lamports: 4_899_840 }); void b.press(never, true); await vi.waitFor(() => expect(rentUntil(b.store, b.feedKey)).toBe(1_300)); expect(b.s.opened).toBe(1);
  b.s.height = 1_200; expect(await b.press(declined)).toMatch(/rent has not arrived yet/); expect(b.s.opened).toBe(1);
  b.s.height = 1_301; expect(await b.press(declined)).toMatch(/reject/i); expect(b.s.opened).toBe(2); expect(rentUntil(b.store, b.feedKey)).toBeNull(); // declined: nothing is on its way
  void b.press(never, true); await vi.waitFor(() => expect(rentUntil(b.store, b.feedKey)).toBe(1_601)); b.s.funded = true; void b.press(never, true); await vi.waitFor(() => expect(rentUntil(b.store, b.feedKey)).toBeNull()); // it arrived
});
it("the node says no to the first transaction: the note goes when the chain shows nothing, and stays when the chain cannot be asked", async () => {
  const no = async (): Promise<string> => { throw new Error("400 Bad Request: "); };
  const b = browser(); await b.press(no); expect(b.s.opened).toBe(1); expect(b.notes()).toEqual([]);
  const c = browser(), conn = (c.ctx as { conn: { getAccountInfo: unknown; getMultipleAccountsInfo: unknown } }).conn; await c.press(async () => { conn.getMultipleAccountsInfo = async () => { throw new Error("503"); }; const was = conn.getAccountInfo as (a: PublicKey) => Promise<unknown>; conn.getAccountInfo = async (a: PublicKey) => { if (a.equals(c.feedKey)) return was(a); throw new Error("503"); }; return no(); });
  expect(c.notes()).toHaveLength(1); expect(c.notes()[0]!.until).not.toBeNull();
});
it("the node says no, and the accounts are there all the same: their only keys are kept, and the launch goes on", async () => {
  const b = browser(), conn = (b.ctx as { conn: { getAccountInfo: unknown; getMultipleAccountsInfo: unknown } }).conn, launcher = (b.ctx as { dep: { launcher: { program: PublicKey } } }).dep.launcher.program;
  const there = { owner: launcher, data: Buffer.alloc(512), lamports: 1 }, record = () => new PublicKey(b.notes()[0]!.record);
  await b.press(async () => { if (b.s.opened > 1) return declined(); const r = record(), was = conn.getAccountInfo as (a: PublicKey) => Promise<unknown>; conn.getAccountInfo = async (a: PublicKey) => (a.equals(r) ? there : was(a)); conn.getMultipleAccountsInfo = async (as: PublicKey[]) => as.map((a) => (a.equals(r) ? there : null)); throw new Error("400 Bad Request: "); });
  expect(b.notes()).toHaveLength(1); expect(b.s.opened).toBe(2);
});
