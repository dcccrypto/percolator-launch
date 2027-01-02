// @vitest-environment node
/**
 * Repro + Control for Idea #4 (real programs):
 * `readyFeed` (`lib/engine/addons/token-launch/flow.ts:166-171`):
 * Writes `keepRent(d.store, feed, height + 3 * BLOCKS)` (+450 blocks, ~3 min) BEFORE opening the
 * wallet prompt (`runPlan`).
 *  - Repro A (reload/tab close during wallet prompt): if the user closes or reloads the tab while
 *    the feed-rent wallet prompt is open, `dropRent` never runs. On reload, pressing Launch again
 *    sees `height <= until`, SKIPS paying feed rent, and hangs in `startFeed` for 90s until timeout!
 *  - Repro B (two tabs): Tab 1 opens the wallet prompt (`keepRent` written). Tab 2 clicks Launch,
 *    sees `height <= until`, skips paying rent, enters `startFeed`. Tab 1 declines (`dropRent`).
 *    Tab 2 never pays rent and fails after 90s!
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { launchTokenFlow } from "@/lib/engine/addons/token-launch/flow";
import { memoryLaunchStore } from "@/lib/engine/addons/launcher/store";
import { DEFAULT_BUFFER, U as TU } from "@/lib/engine/addons/token-launch/terms";
import { SDK, U, realWorld } from "../engine/addons/real-world";

async function setup() {
  const s = await realWorld();
  const { w, conn, ctx } = s;
  const creator = Keypair.generate();
  w.fund(creator.publicKey);
  const feedKey = Keypair.generate().publicKey;
  const store = memoryLaunchStore();
  let funded = false;
  const fullConn = Object.assign(Object.create(conn), {
    getBalance: async () => 5_000_000_000,
    getTokenAccountBalance: async () => ({ value: { amount: String(5_000n * U) } }),
    getBlockHeight: async () => Number(w.slot),
    getLatestBlockhash: async () => ({ blockhash: w.svm.latestBlockhash(), lastValidBlockHeight: Number(w.slot) + 150 }),
    getRecentPrioritizationFees: async () => [{ prioritizationFee: 1000 }],
  });
  const fullCtx = { ...ctx, conn: fullConn, dep: { ...ctx.dep, pushFeed: { program: w.addons.pushFeed, set: w.set.publicKey, registrar: w.registrar.publicKey } } } as any;
  const feedFn = vi.fn(async () => ({ status: funded ? ("live" as const) : ("unfunded" as const), feed: feedKey.toBase58(), lamports: Number(w.svm.minimumBalanceForRentExemption(576n)), oiCapUsd: 1000, spreadBps: 150, flags: [] }));
  const wallet = { publicKey: creator.publicKey, signTransaction: async (t: any) => t };
  const args = { mint: Keypair.generate().publicKey.toBase58(), symbol: "TOK", choices: { spreadBps: 150n, lpAmount: 1_000n * TU, bufAmount: DEFAULT_BUFFER } };
  return { fullCtx, store, feedKey, feedFn, wallet, args, setFunded: (v: boolean) => { funded = v; }, isFunded: () => funded };
}

describe.skipIf(!SDK)("aw2-03: readyFeed keepRent before wallet approval locks out launch after reload or Tab 1 decline", () => {
  afterEach(() => vi.restoreAllMocks());

  it("control: declining the wallet prompt in the same tab clears keepRent so a retry immediately prompts and pays rent", async () => {
    const h = await setup();
    let clock = 1_000;
    const sleep = async (ms: number) => { clock += ms; };
    const sender = vi.fn()
      .mockRejectedValueOnce(new Error("User rejected the request."))
      .mockImplementationOnce(async () => { h.setFunded(true); throw new Error("stop-after-rent"); });

    await expect(launchTokenFlow({ ctx: h.fullCtx, wallet: h.wallet, store: h.store, feed: h.feedFn, sender: sender as never, now: () => clock, sleep }, h.args)).rejects.toThrow(/User rejected/);
    expect(h.isFunded()).toBe(false);

    await expect(launchTokenFlow({ ctx: h.fullCtx, wallet: h.wallet, store: h.store, feed: h.feedFn, sender: sender as never, now: () => clock, sleep }, h.args)).rejects.toThrow(/stop-after-rent/);
    expect(sender).toHaveBeenCalledTimes(2);
    expect(h.isFunded()).toBe(true);
  }, 60_000);

  it("repro A (reload while wallet prompt open): closing/reloading before signing leaves keepRent stuck for 450 blocks; next Launch skips rent and fails after 90s", async () => {
    const h = await setup();
    let clock = 1_000;
    const sleep = async (ms: number) => { clock += ms; };
    let promptOpened!: () => void;
    const waitOpened = new Promise<void>((r) => { promptOpened = r; });

    // Tab 1 opens wallet prompt; user reloads/closes tab before approving or rejecting
    const sender1 = vi.fn(() => { promptOpened(); return new Promise<string>(() => {}); });
    void launchTokenFlow({ ctx: h.fullCtx, wallet: h.wallet, store: h.store, feed: h.feedFn, sender: sender1 as never, now: () => clock, sleep }, h.args);
    await waitOpened;
    expect(h.store.get(`percolator:feed-rent:v1:${h.feedKey.toBase58()}`)).not.toBeNull();

    // After reload: user presses Launch again -> must prompt to pay rent, NOT skip rent and time out 90s!
    const sender2 = vi.fn(async () => { h.setFunded(true); throw new Error("stop-after-rent"); });
    const err = await launchTokenFlow({ ctx: h.fullCtx, wallet: h.wallet, store: h.store, feed: h.feedFn, sender: sender2 as never, now: () => clock, sleep }, h.args).catch((e) => e);

    expect(sender2).toHaveBeenCalledTimes(1);
    expect(String(err)).not.toContain("The price feed's rent has not arrived yet");
  }, 60_000);

  it("repro B (two tabs): Tab 1 opens prompt then declines while Tab 2 already skipped paying rent -> Tab 2 fails after 90s without paying", async () => {
    const h = await setup();
    let clock = 1_000;
    const sleep = async (ms: number) => { clock += ms; await new Promise((r) => setTimeout(r, 0)); };
    let promptOpened!: () => void, decline1!: () => void;
    const waitOpened = new Promise<void>((r) => { promptOpened = r; });

    const sender1 = vi.fn(() => { promptOpened(); return new Promise<string>((_res, rej) => { decline1 = () => rej(new Error("User rejected the request.")); }); });
    const p1 = launchTokenFlow({ ctx: h.fullCtx, wallet: h.wallet, store: h.store, feed: h.feedFn, sender: sender1 as never, now: () => clock, sleep }, h.args).catch(() => {});
    await waitOpened;

    // Tab 2 starts Launch while Tab 1's wallet prompt is open, then Tab 1 declines
    const sender2 = vi.fn(async () => { h.setFunded(true); throw new Error("stop-after-rent"); });
    const p2 = launchTokenFlow({ ctx: h.fullCtx, wallet: h.wallet, store: h.store, feed: h.feedFn, sender: sender2 as never, now: () => clock, sleep }, h.args).catch((e) => e);
    decline1();
    await p1;
    const err2 = await p2;

    expect(sender2).toHaveBeenCalledTimes(1);
    expect(String(err2)).not.toContain("The price feed's rent has not arrived yet");
  }, 60_000);
});
