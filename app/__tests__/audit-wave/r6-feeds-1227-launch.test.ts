// @vitest-environment node
/**
 * Round 6 (27 Dec), 9 and 10. A payment of the price feed's rent whose fate is not known is something that was sent: no sentence after it says that nothing was. A window that "asks" since a time that
 * is not here yet (the clock was set back) holds nobody up. And what the page says a launch takes in SOL. (The town is fb-3-rent-once's.)
 */
import { expect, it, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
const k = () => Keypair.generate().publicKey;
const env = { cfgKey: k(), pushFeed: k(), launcher: k(), cfg: {} } as never;
vi.mock("@/lib/engine/addons/token-launch/plans", async (o) => ({ ...(await o<object>()), tokenLaunchEnv: async () => env, rentsAhead: () => {}, ...Object.fromEntries(["planAccounts", "planRehearsal", "planMarket", "planPrice"].map((f) => [f, async () => ({ label: f, signers: [], instructions: [] })])), priceNow: () => ({}) }));
vi.mock("@/lib/engine/addons/views/enable", async (o) => ({ ...(await o<object>()), readWalletQuote: async () => 10_000_000_000n }));
vi.mock("@/lib/feeds/client", async (o) => ({ ...(await o<object>()), readFeedAccount: () => ({ capUsd: 1_000_000_000n, limPrice: 1_000_000n }), feedIsLive: () => true }));
vi.mock("@/lib/tx", async (o) => ({ ...(await o<object>()), prewarmTxLanding: () => {} }));
import { launchTokenFlow } from "@/lib/engine/addons/token-launch/flow";
import { keepAsking, keepPending, type PendingLaunch } from "@/lib/engine/addons/token-launch/state";
import { memoryLaunchStore } from "@/lib/engine/addons/launcher/store";
import { DEFAULT_BUFFER, DEFAULT_LIQUIDITY } from "@/lib/engine/addons/token-launch/terms";
import * as LAUNCH from "@/lib/engine/addons/token-launch";

const RENT = 4_899_840;
function town(o: { sol?: number; together?: boolean } = {}) {
  const e = env as unknown as { cfgKey: PublicKey; pushFeed: PublicKey }, feedKey = k(), me = k(), mint = k().toBase58(), store = memoryLaunchStore(), at = { clock: 100_000, lamports: 0, sent: [] as string[], unknown: false, onPaid: () => {} };
  const conn = { getBlockHeight: async () => 1_000, getSlot: async () => 1_000, getBalance: async () => o.sol ?? 5e9, getAccountInfo: async (a: PublicKey) => (a.equals(feedKey) && at.lamports ? { owner: e.pushFeed, data: Buffer.alloc(8), lamports: 1 } : null), getMultipleAccountsInfo: async (a: PublicKey[]) => a.map(() => null), getProgramAccounts: async () => [] };
  const ctx = { conn, lean: { isTransientError: () => false, explainError: String }, dep: { launcher: { cfg: e.cfgKey, program: k() }, feedRelay: k() } } as never, terms = { feed: feedKey.toBase58(), oiCapUsd: 5_000, spreadBps: 100, flags: [] };
  const feed = async () => ({ status: at.lamports ? "ready" : "unfunded", lamports: RENT - at.lamports, ...terms });
  const sender = async ({ plan, wallet }: { plan: { label: string }; wallet: { signTransaction(t: unknown): Promise<unknown> } }) => {
    if (plan.label !== "pay for the price feed") throw new Error("User rejected the request.");
    await wallet.signTransaction({}); at.lamports += RENT; at.sent.push(plan.label); at.onPaid(); if (at.unknown) throw new Error("Confirmation timeout: the transaction may still land."); return "sig";
  };
  const press = () => launchTokenFlow({ ctx, store, wallet: { publicKey: me, signTransaction: async (x: unknown) => x, ...(o.together ? { signAllTransactions: async (x: unknown) => x } : {}) }, sleep: async (ms: number) => { at.clock += ms; }, now: () => at.clock, sender, feed } as never, { mint, symbol: "TOK", choices: { spreadBps: 100n, lpAmount: DEFAULT_LIQUIDITY, bufAmount: DEFAULT_BUFFER } }).then(() => "ok", (x: Error) => x.message);
  return { at, me, mint, store, feedKey, press, cfg: e.cfgKey };
}
it.each([false, true])("9: the rent went out (its fate unknown: %s) and another launch of this wallet is in doubt: the sentence says that the rent is paid, not that nothing was sent", async (unknown) => {
  const h = town(), note: PendingLaunch = { record: k().toBase58(), market: k().toBase58(), mint: h.mint, symbol: "TOK", relay: Array(32).fill(1), at: 0, until: 5_000 };
  h.at.unknown = unknown; h.at.onPaid = () => keepPending(h.store, h.cfg, h.me, note); // another tab wrote it down meanwhile
  const said = await h.press(); expect(h.at.sent).toHaveLength(1); expect(said).toMatch(/rent is paid/); expect(said).not.toMatch(/nothing new was sent/i);
});
it("5: a wallet window that asks since a time that is not here yet holds nobody up", async () => {
  const h = town(); keepAsking(h.store, h.feedKey, h.at.clock + 3_600_000); const from = h.at.clock; expect(await h.press()).toMatch(/reject/i); expect(h.at.sent).toHaveLength(1); expect(h.at.clock - from).toBeLessThan(60_000);
});
it("10: with 0.016 to 0.018 SOL a launch does not start: seven accounts take 0.0184", async () => {
  for (const sol of [16_000_000, 18_000_000, 18_369_280 + RENT]) { const h = town({ sol }); expect(await h.press()).toMatch(/^Launching takes about 0\.025 SOL/); expect(h.at.sent).toEqual([]); }
  const { launchSol } = LAUNCH, all = launchSol(); expect(all.needs).toBeGreaterThan(18_369_280 + 1_000_000); expect(all.needs).toBeLessThan(21_000_000);
  // whoever had what was asked for at the start has it at every later step
  expect(launchSol(undefined, "market").needs + all.market).toBeLessThanOrEqual(all.needs); expect(launchSol(undefined, "priced").needs + all.market + all.price).toBeLessThanOrEqual(all.needs);
});
it("11: a wallet that signs one step at a time needs 0.01 SOL more, and is told before anything is paid; one that signs together does not", async () => {
  const takes = LAUNCH.launchSol().needs + RENT, floor = 10_000_000;
  for (const sol of [takes, takes + floor - 1]) {
    const h = town({ sol }); expect(await h.press()).toMatch(/^Launching takes about 0\.025 SOL for the new accounts, and 0\.010 SOL more has to stay in the wallet; this wallet holds /); expect(h.at.sent).toEqual([]);
  }
  for (const h of [town({ sol: takes + floor }), town({ sol: takes, together: true })]) { await h.press(); expect(h.at.sent).toHaveLength(1); }
  expect(await town({ sol: takes - 1, together: true }).press()).toMatch(/^Launching takes about 0\.025 SOL for the new accounts; this wallet holds /);
});
