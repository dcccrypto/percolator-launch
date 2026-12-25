// @vitest-environment happy-dom
/** A launch whose first step was sent and not confirmed: Finish launch at once, no second launch until the chain shows the first did not land. Real hook, flow and store; opening the market afterwards is stubbed. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { Keypair, PublicKey, type Signer, type TransactionInstruction } from "@solana/web3.js";
import { MAGIC, MARKET_SIZE, STATUS, companions } from "@percolator/lean";
import { useLauncher, SETTLE_POLL_MS } from "@/hooks/lean/addons/useLauncher";
import { DEFAULT_LAUNCH, type LaunchEnv, type LaunchInputs } from "@/lib/engine/addons/launcher/plans";
import { memoryLaunchStore, loadLaunches, type LaunchStore } from "@/lib/engine/addons/launcher/store";
import { ADDRESS_IN_USE_LINE, LAUNCH_CLOSED } from "@/lib/engine/addons/launcher/flows";

const holder = vi.hoisted(() => ({ env: null as unknown, me: null as unknown, openFails: false, elsewhere: false, usdcRead: null as Error | null, send: null as unknown as (a: { instructions: unknown[]; signers: unknown[] }) => Promise<string> }));
vi.mock("@/lib/engine/addons/launcher/plans", async (o) => ({ ...(await o<typeof import("@/lib/engine/addons/launcher/plans")>()), launchEnv: async () => holder.env }));
vi.mock("@/lib/tx", async (o) => ({ ...(await o<typeof import("@/lib/tx")>()), sendTx: (a: { instructions: unknown[]; signers: unknown[] }) => holder.send(a) }));
vi.mock("@/lib/engine/addons/views/enable", async (o) => ({ ...(await o<typeof import("@/lib/engine/addons/views/enable")>()), readEnableChain: async () => { if (holder.elsewhere) return { stage: "ready", lpEquity: 1n, lpAuth: null }; throw new Error("market account not found"); }, openTradingFlow: async () => { if (holder.openFails) throw new Error("User rejected the request."); return { signatures: [], state: { stage: "ready", lpEquity: 1n, lpAuth: null } }; } }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: holder.me, signTransaction: async (t: unknown) => t }) }));

const { launcher: L, feedRelay: F } = companions;
const k = () => Keypair.generate().publicKey;
const creator = k(); holder.me = creator;
let creatorNow = creator;
const feedKey = k();
const inputs: LaunchInputs = { feed: { label: "BTC", symbol: "BTC", feed: feedKey, feedType: 1, feedId: Buffer.alloc(32, 7), shard: 0 }, feedPrice: 100_000_000n, ...DEFAULT_LAUNCH };
const open = { lpAmount: 1_000_000_000n };
const cfg = { protocolBps: 2000n, bufferBps: 1200n, minTradeFeeBps: 5n, bufCooldown: 0n, bufDelay: 300n, protocolOwner: k() } as LaunchEnv["cfg"];
const registryData = (() => { const b = Buffer.alloc(L.FEED_REGISTRY_SIZE); b.writeUInt32LE(0x52464c50, 0); b.writeBigUInt64LE(1n, 8); feedKey.toBuffer().copy(b, 64); return b; })();
const relayRootData = (() => { const b = Buffer.alloc(F.ROOT_SIZE); b.writeUInt32LE(0x54525246, 0); b.writeBigUInt64LE(1n, 8); feedKey.toBuffer().copy(b, 192); return b; })();
const env: LaunchEnv = { launcher: k(), cfgKey: k(), cfg, percolator: k(), dex: k(), quoteMint: k(), insuranceModule: k(), feedRelay: k(), registry: k(), registryData, relayRoot: k(), relayRootData, gate: null, rent: { record: 1, market: 2, relay: 4 } };
holder.env = env;

/** the chain: what the record read answers, and the finalized block height (the blockhash of this launch dies after 1000) */
let records = new Map<string, Buffer>(), height = 900, sends: { step: 1 | 2; record: string; market: string }[] = [];
const get = (a: PublicKey) => { const d = records.get(a.toBase58()); return d ? { data: d, owner: env.launcher, executable: false, lamports: 1 } : null; };
const conn = {
  getAccountInfo: async (a: PublicKey) => get(a), getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map(get), getProgramAccounts: async () => [], getSlot: async () => 1,
  getBalance: async () => 1_000_000_000, getTokenAccountBalance: async () => { if (holder.usdcRead) throw holder.usdcRead; return { value: { amount: "5000000000" } }; },
  getLatestBlockhash: async () => ({ blockhash: PublicKey.default.toBase58(), lastValidBlockHeight: 1000 }), getBlockHeight: async () => height,
};
const ctx = { conn, lean: { isTransientError: () => false, explainError: (e: unknown) => String(e), deployment: { programs: {}, quoteMint: env.quoteMint } }, dep: { launcher: { cfg: env.cfgKey, program: env.launcher } } } as never;

const MAY_LAND = "Confirmation timeout (90s) — tx may still land. Check explorer: abc";
/** put the record of the step-1 transaction on chain */
const land = (record: PublicKey, market: PublicKey) => { const b = Buffer.alloc(L.MARKET_RECORD_SIZE); b.writeUInt32LE(0x524d4c50, 0); market.toBuffer().copy(b, 40); creatorNow.toBuffer().copy(b, 72); records.set(record.toBase58(), b); setMarket(market, STATUS.ACTIVE); };
/** the market account: made in the same transaction as the record */
function setMarket(market: PublicKey, status: number) { const b = Buffer.alloc(MARKET_SIZE); b.writeUInt32LE(MAGIC.MARKET, 0); b[4] = status; records.set(market.toBase58(), b); }
let next: (string | null)[] = [], last: [PublicKey, PublicKey] | null = null;
holder.send = async (a) => {
  const step = (a.instructions as TransactionInstruction[]).length === 3 ? 1 : 2, keys = (a.signers as Signer[]).map((s) => s.publicKey);
  if (step === 1) last = [keys[0], keys[1]];
  sends.push({ step, record: keys[0].toBase58(), market: keys[1]?.toBase58() ?? "" });
  const fail = next.shift();
  if (fail) throw new Error(fail);
  if (step === 1) land(keys[0], keys[1]);
  return `sig${sends.length}`;
};

let store: LaunchStore;
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const mount = async () => { const h = renderHook(() => useLauncher(ctx, null, 1_000_000, store)); await tick(100); return h; };
type H = Awaited<ReturnType<typeof mount>>;
const launch = async (h: H) => { await act(async () => { await h.result.current.launch(inputs, open); }); };
// the timers run too: the flow waits before it looks again for an address in use
const resume = async (h: H) => { await act(async () => { const p = h.result.current.resume(open); await vi.advanceTimersByTimeAsync(2_000); await p; }); };
beforeEach(() => {
  vi.useFakeTimers(); store = memoryLaunchStore(); records = new Map(); height = 900; sends = []; next = []; last = null;
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("a first step that may still land", () => {
  it("offers Finish launch at once and refuses a second launch with new keys", async () => {
    next = [MAY_LAND];
    const h = await mount();
    await launch(h);
    expect(h.result.current.unsettled).toBe(true);
    expect(h.result.current.pending?.record.publicKey.toBase58()).toBe(sends[0].record);
    await launch(h);
    expect(sends).toHaveLength(1);
    expect(h.result.current.error).toMatch(/not known yet whether it landed/);
  });
  it("Finish launch sends the same record and market, never new ones", async () => {
    next = [MAY_LAND];
    const h = await mount();
    await launch(h);
    await resume(h);
    expect(sends.map((s) => s.step)).toEqual([1, 1, 2]);
    expect([sends[1].record, sends[1].market]).toEqual([sends[0].record, sends[0].market]);
    expect([h.result.current.pending, h.result.current.unsettled]).toEqual([null, false]);
  });
  it("when the chain shows it landed, only Finish launch is left, and it sends step 2 alone", async () => {
    next = [MAY_LAND];
    const h = await mount();
    await launch(h);
    land(...last!);
    await tick(SETTLE_POLL_MS);
    expect(h.result.current.unsettled).toBe(false);
    expect(h.result.current.pending?.done).toEqual([true, false]);
    expect(h.result.current.note).toMatch(/Your market was created. Press Finish launch/);
    await resume(h);
    expect(sends.map((s) => s.step)).toEqual([1, 2]);
  });
  it("is not called lost while the blockhash can still be used; after it and with no record, a new launch is allowed", async () => {
    next = [MAY_LAND];
    const h = await mount();
    await launch(h);
    height = 1000;
    await tick(3 * SETTLE_POLL_MS);
    expect(h.result.current.unsettled).toBe(true);
    height = 1001;
    await tick(SETTLE_POLL_MS);
    expect([h.result.current.unsettled, h.result.current.pending]).toEqual([false, null]);
    expect(h.result.current.note).toMatch(/did not go through and no market was created/);
    expect(loadLaunches(store, env.cfgKey, creator)).toEqual([]);
    await launch(h);
    expect(sends.map((s) => s.step)).toEqual([1, 1, 2]);
    expect(sends[1].record).not.toBe(sends[0].record);
  });
  it("stays unsettled after a reload, also when the page was closed while the send was in flight", async () => {
    const real = holder.send;
    holder.send = () => new Promise<string>(() => {});
    const first = await mount();
    act(() => { void first.result.current.launch(inputs, open); });
    await tick(100);
    first.unmount();
    holder.send = real;
    const h = await mount();
    expect(h.result.current.unsettled).toBe(true);
    await launch(h);
    expect(sends).toHaveLength(0);
  });
  it("a Finish launch the user rejects, or that finds the address taken, leaves it unsettled", async () => {
    for (const refusal of ["User rejected the request.", "Allocate: account Address already in use"]) {
      store = memoryLaunchStore(); sends = []; next = [MAY_LAND, refusal];
      const h = await mount();
      await launch(h);
      await resume(h);
      expect(h.result.current.unsettled).toBe(true);
      // never "press Launch market again, it starts over with fresh addresses": the address may be taken by our own first send
      expect(h.result.current.error).not.toBe(ADDRESS_IN_USE_LINE);
      expect(loadLaunches(store, env.cfgKey, creator)).toHaveLength(1);
      await launch(h);
      expect(sends).toHaveLength(2);
      cleanup();
    }
  });
  it("a rejected prompt is not unsettled: a fresh launch goes", async () => {
    next = ["User rejected the request."];
    const h = await mount();
    await launch(h);
    expect([h.result.current.unsettled, h.result.current.pending]).toEqual([false, null]);
    await launch(h);
    expect(sends.map((s) => s.step)).toEqual([1, 1, 2]);
    expect(sends[1].record).not.toBe(sends[0].record);
  });
});

describe("a launch belongs to the wallet that made it", () => {
  afterEach(() => { holder.me = creator; holder.openFails = false; holder.usdcRead = null; });
  const as = async (h: H, who: PublicKey | null) => { holder.me = who; h.rerender(); await tick(100); };
  const shown = (h: H) => { const { unopened, opened, error, note, last: l, pending, status } = h.result.current; return { unopened, opened, error, note, last: l, pending, status }; };
  const nothing = { unopened: null, opened: null, error: null, note: null, last: null, pending: null, status: null };
  it("a stopped opening is offered to its own wallet only, also after the other wallet pressed Launch", async () => {
    holder.openFails = true;
    const h = await mount();
    await launch(h);
    const mine = h.result.current.unopened!;
    expect(mine.market.toBase58()).toBe(sends[0].market);
    expect(h.result.current.error).toMatch(/Your market is saved: press Finish opening\.$/);
    await as(h, null); expect(shown(h)).toEqual(nothing);
    const other = k();
    await as(h, other); expect(shown(h)).toEqual(nothing);
    holder.usdcRead = new Error("could not find account"); // the other wallet has no USDC: its press fails before anything is sent
    await launch(h);
    expect(h.result.current.error).toMatch(/USDC/);
    expect([h.result.current.unopened, h.result.current.opened]).toEqual([null, null]);
    expect(h.result.current.error).not.toMatch(/press Finish opening/);
  });
  it("'Your market is open' is not shown to the next wallet, and is there again for the first one", async () => {
    const h = await mount();
    await launch(h);
    const market = h.result.current.opened;
    expect(market).toBe(sends[0].market);
    await as(h, k()); expect(shown(h)).toEqual(nothing);
    await as(h, creator); expect(h.result.current.opened).toBe(market);
  });
  it("a launch that was finished in another tab ends here too: nothing is sent, and the money that left the wallet does not stop it", async () => {
    next = [null, "User rejected the request."];
    const h = await mount();
    await launch(h);
    expect(h.result.current.pending?.done).toEqual([true, false]);
    const before = sends.length;
    holder.elsewhere = true; holder.usdcRead = new Error("could not find account");
    await resume(h);
    holder.elsewhere = false;
    expect(sends).toHaveLength(before);
    expect([h.result.current.opened, h.result.current.pending, h.result.current.error]).toEqual([last![1].toBase58(), null, null]);
    expect(loadLaunches(store, env.cfgKey, creator)).toEqual([]);
  });
  it("after a different market was launched, the earlier stopped launch is offered again", async () => {
    next = [null, "User rejected the request."];
    const h = await mount();
    await launch(h);
    const first = h.result.current.pending!.record.publicKey.toBase58();
    await launch(h);
    expect(h.result.current.opened).toBe(last![1].toBase58());
    expect(h.result.current.pending?.record.publicKey.toBase58()).toBe(first);
  });
  it("after a different market was launched but not opened, the earlier stopped launch is still offered", async () => {
    next = [null, "User rejected the request."];
    const h = await mount();
    await launch(h);
    const first = h.result.current.pending!.record.publicKey.toBase58();
    holder.openFails = true;
    await launch(h);
    expect(h.result.current.unopened?.market.toBase58()).toBe(last![1].toBase58());
    expect(h.result.current.pending?.record.publicKey.toBase58()).toBe(first);
  });
  it("a launch declined before anything was sent is not offered later, neither after a successful one nor after a reload", async () => {
    next = ["User rejected the request."];
    const h = await mount();
    await launch(h);
    expect([h.result.current.pending, sends.length]).toEqual([null, 1]);
    await launch(h);
    expect([h.result.current.opened, h.result.current.pending]).toEqual([last![1].toBase58(), null]);
    h.unmount();
    expect((await mount()).result.current.pending).toBeNull();
  });
  it("a different launch declined before anything was sent leaves the earlier stopped launch on offer", async () => {
    next = [null, "User rejected the request.", "User rejected the request."];
    const h = await mount();
    await launch(h);
    const first = h.result.current.pending!.record.publicKey.toBase58();
    await launch(h);
    expect(h.result.current.opened).toBeNull();
    expect(h.result.current.pending?.record.publicKey.toBase58()).toBe(first);
  });
  it("a launch that ends after a wallet switch leaves the new wallet's own stopped launch on offer", async () => {
    const other = k(); holder.me = other; next = [null, "User rejected the request."];
    const h = await mount();
    creatorNow = other; await launch(h); creatorNow = creator;
    const theirs = h.result.current.pending!.record.publicKey.toBase58();
    await as(h, creator);
    const real = holder.send; let go = () => {};
    holder.send = async (a) => { await new Promise<void>((r) => { go = r; }); return real(a); };
    let run!: Promise<unknown>;
    act(() => { run = h.result.current.launch(inputs, open); });
    await tick(100); holder.send = real; await as(h, other);
    await act(async () => { go(); await vi.advanceTimersByTimeAsync(5_000); await run; });
    expect(h.result.current.pending?.record.publicKey.toBase58()).toBe(theirs);
    expect(h.result.current.opened).toBeNull();
  });
  it("a USDC balance that could not be read is not called 0: nothing is sent and the text says the network is the problem", async () => {
    holder.usdcRead = new Error("429 Too Many Requests");
    const h = await mount();
    let ended = false;
    act(() => { void h.result.current.launch(inputs, open).then(() => { ended = true; }); });
    await tick(11_900);
    expect([ended, h.result.current.busy]).toEqual([false, true]); // it asks again by itself for 12 s
    await tick(200);
    expect(ended).toBe(true);
    expect(sends).toEqual([]);
    expect(h.result.current.error).toBeTruthy();
    expect(h.result.current.error).not.toMatch(/holds 0|0\.00 USDC/);
  });
});

describe("a stopped launch whose market somebody closed meanwhile", () => {
  const stop = async () => { next = [null, "User rejected the request."]; const h = await mount(); await launch(h); expect(h.result.current.pending?.done).toEqual([true, false]); h.unmount(); };
  it.each([["winding down", STATUS.WINDDOWN], ["gone", null]] as [string, number | null][])("%s: the page stops offering Finish launch, says why, and a new launch works", async (_n, status) => {
    await stop();
    if (status === null) records.delete(last![1].toBase58()); else setMarket(last![1], status);
    const h = await mount(); await tick(100);
    expect(h.result.current.pending).toBeNull();
    expect(h.result.current.note).toBe(LAUNCH_CLOSED);
    expect(loadLaunches(store, env.cfgKey, creator)).toEqual([]);
    const before = sends.length;
    await launch(h);
    expect(sends.slice(before).map((s) => s.step)).toEqual([1, 2]);
  });
  it("closed while the page is open: Finish launch opens no wallet and says why", async () => {
    next = [null, "User rejected the request."];
    const h = await mount(); await launch(h);
    setMarket(last![1], STATUS.WINDDOWN);
    const before = sends.length;
    await resume(h);
    expect(sends).toHaveLength(before);
    expect(h.result.current.pending).toBeNull();
    expect(`${h.result.current.error ?? ""}${h.result.current.note ?? ""}`).toContain(LAUNCH_CLOSED);
  });
  it("still open: Finish launch stays on offer", async () => {
    await stop();
    const h = await mount(); await tick(100);
    expect(h.result.current.pending?.done).toEqual([true, false]);
    expect(h.result.current.note).toBeNull();
  });
});
