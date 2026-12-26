// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { launchTokenFlow } from "@/lib/engine/addons/token-launch/flow";
import { memoryLaunchStore } from "@/lib/engine/addons/launcher/store";
import { DEFAULT_BUFFER, U as TU } from "@/lib/engine/addons/token-launch/terms";
import { SDK, U, realWorld } from "../engine/addons/real-world";

async function setupRentTabs() {
  const s = await realWorld();
  const { w, conn, ctx } = s;
  const creator = Keypair.generate();
  w.fund(creator.publicKey);
  const feedKey = Keypair.generate().publicKey;
  const store = memoryLaunchStore();
  let rentTxCount = 0;
  const fullConn = Object.assign(Object.create(conn), {
    getBalance: async () => 5_000_000_000,
    getTokenAccountBalance: async () => ({ value: { amount: String(5_000n * U) } }),
    getBlockHeight: async () => Number(w.slot),
    getLatestBlockhash: async () => {
      await new Promise((r) => setTimeout(r, 20));
      return { blockhash: w.svm.latestBlockhash(), lastValidBlockHeight: Number(w.slot) + 150 };
    },
    getRecentPrioritizationFees: async () => [{ prioritizationFee: 1000 }],
  });
  const fullCtx = { ...ctx, conn: fullConn, dep: { ...ctx.dep, pushFeed: { program: w.addons.pushFeed, set: w.set.publicKey, registrar: w.registrar.publicKey } } } as any;
  const rent = Number(w.svm.minimumBalanceForRentExemption(576n)); // what this chain asks for a feed: more than twice that is not paid (aw9-money)
  const feedFn = vi.fn(async () => ({ status: "unfunded" as const, feed: feedKey.toBase58(), lamports: rent, oiCapUsd: 1000, spreadBps: 150, flags: [] }));
  const wallet = { publicKey: creator.publicKey, signTransaction: async (t: any) => t };
  const args = { mint: Keypair.generate().publicKey.toBase58(), symbol: "TOK", choices: { spreadBps: 150n, lpAmount: 1_000n * TU, bufAmount: DEFAULT_BUFFER } };
  return { fullCtx, store, feedFn, wallet, args, inc: () => ++rentTxCount, count: () => rentTxCount };
}

describe.skipIf(!SDK)("F05: readyFeed concurrent two-tab Launch on unfunded token pays feed rent twice", () => {
  afterEach(() => vi.restoreAllMocks());

  it("control: sequential Tab 2 after Tab 1's whileOpen wrote keepRent sends only 1 feed rent tx", async () => {
    const h = await setupRentTabs();
    let releaseTab1!: () => void;
    const tab1Sender = vi.fn(async ({ plan, wallet }: any) => {
      if (plan.label === "pay for the price feed") { await wallet.signTransaction({}); h.inc(); }
      return new Promise<string>((r) => { releaseTab1 = () => r("sig1"); });
    });
    const tab2Sender = vi.fn(async ({ plan }: any) => { if (plan.label === "pay for the price feed") h.inc(); return "sig2"; });
    let clock = 0;
    const p1 = launchTokenFlow({ ctx: h.fullCtx, wallet: h.wallet, store: h.store, feed: h.feedFn, sender: tab1Sender as never, now: () => clock, sleep: async (ms) => { clock += ms; } }, h.args).catch(() => {});
    await new Promise((r) => setTimeout(r, 40)); // allow Tab 1's async whileOpen tick() to write keepRent
    await launchTokenFlow({ ctx: h.fullCtx, wallet: h.wallet, store: h.store, feed: h.feedFn, sender: tab2Sender as never, now: () => clock, sleep: async (ms) => { clock += ms; } }, h.args).catch(() => {});
    releaseTab1();
    await p1;
    expect(h.count()).toBe(1);
  }, 60_000);

  it("repro: concurrent two-tab Launch before async whileOpen writes keepRent sends 2 feed rent transfers (double charge)", async () => {
    const h = await setupRentTabs();
    let clock = Date.now(); const sleep = async (ms: number) => { clock += ms; await new Promise((r) => setTimeout(r, 0)); }; // the tab that waits, waits by this clock
    const sender = vi.fn(async ({ plan, wallet }: any) => {
      if (plan.label === "pay for the price feed") { await wallet.signTransaction({}); h.inc(); }
      throw new Error("Confirmation timeout (60s), tx may still land"); // paid, and the answer is not known
    });
    await Promise.allSettled([
      launchTokenFlow({ ctx: h.fullCtx, wallet: h.wallet, store: h.store, feed: h.feedFn, sender: sender as never, now: () => clock, sleep }, h.args),
      launchTokenFlow({ ctx: h.fullCtx, wallet: h.wallet, store: h.store, feed: h.feedFn, sender: sender as never, now: () => clock, sleep }, h.args),
    ]);
    expect(h.count()).toBe(1);
  }, 60_000);
});
