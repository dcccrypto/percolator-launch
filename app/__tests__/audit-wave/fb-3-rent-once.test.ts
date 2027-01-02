// @vitest-environment node
/** Final review, pack B, 3: the rent of one price feed is paid once, also when two people launch the same token at once, or a tab that waited goes to sleep and wakes up late. No programs needed, so CI runs it. */
import { expect, it, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
const k = () => Keypair.generate().publicKey;
const env = { cfgKey: k(), pushFeed: k(), launcher: k(), cfg: {} } as never;
vi.mock("@/lib/engine/addons/token-launch/plans", async (o) => ({ ...(await o<object>()), tokenLaunchEnv: async () => env, rentsAhead: () => {}, ...Object.fromEntries(["planAccounts", "planRehearsal", "planMarket"].map((f) => [f, async () => ({ label: f, signers: [], instructions: [] })])) }));
vi.mock("@/lib/engine/addons/views/enable", async (o) => ({ ...(await o<object>()), readWalletQuote: async () => 10_000_000_000n }));
vi.mock("@/lib/feeds/client", async (o) => ({ ...(await o<object>()), readFeedAccount: () => ({ capUsd: 1_000_000_000n, limPrice: 1_000_000n }), feedIsLive: () => true }));
vi.mock("@/lib/tx", async (o) => ({ ...(await o<object>()), prewarmTxLanding: () => {} }));
import { launchTokenFlow } from "@/lib/engine/addons/token-launch/flow";
import { keepAsking, rentUntil } from "@/lib/engine/addons/token-launch/state";
import { BusyError } from "@/lib/feeds/client";
import { DEFAULT_BUFFER, DEFAULT_LIQUIDITY } from "@/lib/engine/addons/token-launch/terms";

const RENT = 4_899_840;
/** one token, one feed address that collects what is sent there, one clock. Each person has a browser of their own unless they share one */
function town() {
  const e = env as unknown as { cfgKey: PublicKey; pushFeed: PublicKey }, feedKey = k(), mint = k().toBase58(), paid: string[] = [], at = { clock: 0, lamports: 0, made: false, says: null as null | (() => never) };
  const conn = { getBlockHeight: async () => 1_000 + Math.floor(at.clock / 240), getSlot: async () => 1_000, getBalance: async () => 5e9, getAccountInfo: async (a: PublicKey) => (a.equals(feedKey) && at.made ? { owner: e.pushFeed, data: Buffer.alloc(8), lamports: 1 } : null), getMultipleAccountsInfo: async (a: PublicKey[]) => a.map(() => null), getProgramAccounts: async () => [] };
  const ctx = { conn, lean: { isTransientError: () => false, explainError: String }, dep: { launcher: { cfg: e.cfgKey, program: k() }, feedRelay: k() } } as never;
  const terms = { feed: feedKey.toBase58(), oiCapUsd: 5_000, spreadBps: 100, flags: [] };
  /** as registrar.ts: a feed is made by the first request that finds the rent there */
  const feed = async (_m: string, quote: boolean) => {
    at.says?.();
    if (at.made) return { status: "ready", ...terms };
    const lamports = Math.max(0, RENT - at.lamports);
    if (quote || lamports) return { status: "unfunded", lamports, ...terms };
    at.made = true; return { status: "created", ...terms };
  };
  const browser = () => { const m = new Map<string, string>(); return { get: (x: string) => m.get(x) ?? null, set: (x: string, v: string) => void m.set(x, v), remove: (x: string) => void m.delete(x) }; };
  const wait = async (ms: number) => { const end = at.clock + ms; while (at.clock < end) { at.clock += 50; await new Promise((r) => setTimeout(r, 0)); } };
  const press = (name: string, o: { store?: ReturnType<typeof browser>; /** how long the wallet window stays open */ thinks?: number; sleep?: (ms: number) => Promise<void>; /** just before the wallet answers */ before?: () => void } = {}) => {
    const store = o.store ?? browser();
    const sender = async ({ plan, wallet }: { plan: { label: string }; wallet: { signTransaction(t: unknown): Promise<unknown> } }) => {
      if (plan.label !== "pay for the price feed") throw new Error("User rejected the request.");
      await wait(o.thinks ?? 0); o.before?.(); await wallet.signTransaction({}); at.lamports += RENT; paid.push(name); return `sig-${name}`;
    };
    return { store, done: launchTokenFlow({ ctx, store, wallet: { publicKey: k(), signTransaction: async (x: unknown) => x }, sleep: o.sleep ?? wait, now: () => at.clock, sender, feed } as never, { mint, symbol: "TOK", choices: { spreadBps: 100n, lpAmount: DEFAULT_LIQUIDITY, bufAmount: DEFAULT_BUFFER } }).then(() => "ok", (x: Error) => x.message) };
  };
  return { at, paid, press, browser, feedKey, wait };
}

it("control: one person pays once and goes on to the market", async () => { const h = town(); expect(await h.press("a", { thinks: 500 }).done).toMatch(/reject/i); expect(h.paid).toEqual(["a"]); });
it("two people, one new token, both wallets open: the one who signs second sends nothing and goes on with the feed that is there", async () => {
  const h = town(), a = h.press("a", { thinks: 500 }), b = h.press("b", { thinks: 5_000 });
  expect(await Promise.all([a.done, b.done])).toEqual([expect.stringMatching(/reject/i), expect.stringMatching(/reject/i)]); // both came to the market step, which these wallets turn down
  expect(h.paid).toEqual(["a"]); expect(h.at.lamports).toBe(RENT); expect(rentUntil(b.store, h.feedKey)).toBeNull();
});
it("two tabs of one browser: the one that waited and slept finds the feed made, and its wallet is not opened", async () => {
  const h = town(), store = h.browser(); let slept = false;
  const a = h.press("a", { store, thinks: 2_000 }); await h.wait(200);
  const b = h.press("b", { store, sleep: async (ms) => { if (!slept) { slept = true; await a.done; } await h.wait(ms); } });
  await Promise.all([a.done, b.done]);
  expect(slept).toBe(true); expect(h.paid).toEqual(["a"]);
});
it("a server that says no more feeds between the signature and the sending: nothing is paid", async () => {
  const h = town(), full = "Many price feeds are being created right now, and this hour's are used up.";
  expect(await h.press("a", { before: () => { h.at.says = () => { throw new Error(full); }; } }).done).toContain(full);
  expect(h.paid).toEqual([]);
});
it("a server that does not answer at that moment does not stop a payment that is signed", async () => {
  const h = town(); let asked = 0;
  await h.press("a", { before: () => { h.at.says = () => { if (!asked++) throw new BusyError("busy"); return undefined as never; }; } }).done;
  expect(h.paid).toEqual(["a"]); expect(asked).toBeGreaterThan(1);
});
it("a tab that waits a minute for another one asks the server seldom, and an answer that says nothing (too many requests) does not end its wait", async () => {
  const h = town(), store = h.browser(); let asked = 0; keepAsking(store, h.feedKey, 0);
  h.at.says = () => { asked++; if (h.at.clock > 500 && h.at.clock < 60_000) throw new Error("Too many requests. Please try again later."); return undefined as never; };
  // the other tab's wallet stays open for a minute; then that tab has paid and has the feed
  const b = h.press("b", { store, sleep: async (ms) => { await h.wait(ms); if (h.at.clock < 60_000) keepAsking(store, h.feedKey, h.at.clock); else h.at.made = true; } });
  expect(await b.done).toMatch(/reject/i); // at the market step
  expect(h.paid).toEqual([]); expect(h.at.clock).toBeGreaterThanOrEqual(60_000); expect(asked).toBeLessThanOrEqual(9); // the quote, 6 in the minute, one before it would pay, and the start
});
it("two tabs that both waited for a third do not both go", async () => {
  const h = town(), store = h.browser(); keepAsking(store, h.feedKey, 0); // a window that was closed: its note is old after some seconds
  await Promise.all([h.press("b", { store, thinks: 1_000 }).done, h.press("c", { store, thinks: 1_000 }).done]);
  expect(h.paid).toHaveLength(1);
});
