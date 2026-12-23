// @vitest-environment happy-dom
/** Create panel with any token: picker ok / refused, the live steps (waiting, live, timeout + retry), and the mint tick on a flagged token. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { act, cleanup, fireEvent, render, renderHook } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { CreateMarketPanel } from "@/components/lean/addons/CreateMarketPanel";
import { feedIsLive, readFeedAccount } from "@/lib/feeds/client";
import { memoryLaunchStore, saveLaunch } from "@/lib/engine/addons/launcher/store";
import { newLaunchSession, userLaunchFeed, USER_LAUNCH } from "@/lib/engine/addons/launcher/plans";

const launch = vi.fn(async () => null);
const L = {
  markets: [], feeds: [{ label: "BTC / USD", symbol: "BTC", feed: Keypair.generate().publicKey, feedType: 1, feedId: Buffer.alloc(32, 1), shard: 0 }],
  cfg: { minTradeFeeBps: 0n, protocolBps: 1000n, bufferBps: 1000n, lpBps: 1000n }, gate: null, marks: { BTC: 100_000_000_000n }, publishTimes: { BTC: Math.floor(Date.now() / 1000) },
  refresh: async () => {}, error: null, busy: false, status: null, pending: null, last: null, waiting: null, cancelWait: () => {}, launch, resume: async () => null,
};
vi.mock("@/hooks/lean/addons/useLauncher", () => ({ useLauncher: () => L }));
const me = vi.hoisted(() => ({ key: null as unknown }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: me.key, signTransaction: async (t: unknown) => t }) }));
vi.mock("@/components/lean/addons/LauncherMarketsTable", () => ({ LauncherMarketsTable: () => null }));

me.key = Keypair.generate().publicKey;
const other = Keypair.generate().publicKey.toBase58();
const good = Keypair.generate().publicKey.toBase58(), bad = Keypair.generate().publicKey.toBase58(), feed = Keypair.generate().publicKey.toBase58();
const token = (mint: string, symbol: string, status: "ok" | "refused", flags: string[], reasons: string[] = []) =>
  ({ mint, symbol, name: `${symbol} coin`, icon: null, decimals: 5, priceUsd: 0.000023, liquidityUsd: 80_000, holders: 10, ageHours: 100, check: { status, tier: "thin", flags, reasons } });
let flags: string[] = [];
const api = vi.fn(async (url: string, init?: RequestInit) => {
  if (url.startsWith("/api/lean/tokens")) return new Response(JSON.stringify({ results: [token(good, "BONK", "ok", flags), token(other, "BONK2", "ok", flags), token(bad, "RUG", "refused", ["new"], ["This token's pools hold $8,200. A market needs at least $25,000."])] }));
  if (init?.method === "POST") return new Response(JSON.stringify({ status: "created", feed, mint: good, symbol: "BONK", displaySymbol: "1MBONK", unitExp: -12, tier: "thin", flags, oiCapUsd: 5000.5 }));
  return new Response("{}", { status: 500 });
});

/** the 512-byte PushFeed account: `posts` pushers have reported, `price` is the aggregate */
const account = (price: bigint, posts: number, slot: bigint) => {
  const b = Buffer.alloc(512); b.write("FEED", 0); b.write("PFDA", 32); b.writeBigUInt64LE(price, 8); b.writeBigUInt64LE(price ? slot : 0n, 24);
  for (let i = 0; i < posts; i++) { b.writeBigUInt64LE(23_410_000n, 120 + 40 * i); b.writeBigUInt64LE(slot, 144 + 40 * i); }
  return b;
};
let chain: { price: bigint; posts: number } | null = null;
const conn = { getAccountInfoAndContext: vi.fn(async () => ({ context: { slot: 1000 }, value: chain ? { data: account(chain.price, chain.posts, 990n) } : null })) };

const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const panel = async () => {
  const r = render(<CreateMarketPanel ctx={{ dep: { feedRelay: null }, conn } as never} />);
  fireEvent.change(r.getByTestId("token-search"), { target: { value: "bonk" } });
  await tick(400);
  return r;
};
const submit = (r: Awaited<ReturnType<typeof panel>>) => r.getByTestId("launcher-submit") as HTMLButtonElement;
beforeEach(() => { vi.useFakeTimers(); flags = []; chain = null; launch.mockClear(); api.mockClear(); vi.stubGlobal("fetch", api); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("token picker", () => {
  it("shows each result with its check; a refused one says why and cannot be picked", async () => {
    const r = await panel();
    expect(r.getByTestId(`token-result-${good}`).textContent).toMatch(/BONK.*Liquidity \$80,000 · age 4 d · thin market/);
    expect(r.getByTestId(`token-reasons-${bad}`).textContent).toMatch(/\$8,200/);
    expect((r.getByTestId(`token-pick-${bad}`) as HTMLButtonElement).disabled).toBe(true);
    expect((r.getByTestId(`token-pick-${good}`) as HTMLButtonElement).disabled).toBe(false);
  });
  it("waits with the count of price sources, then shows the live price with its unit and launches on it", async () => {
    const r = await panel();
    chain = { price: 0n, posts: 1 };
    fireEvent.click(r.getByTestId(`token-pick-${good}`));
    await tick(100);
    expect(r.getByTestId("launcher-token-steps").textContent).toContain("1 of 3 price sources have reported, needs 2");
    expect(submit(r).disabled).toBe(true);
    chain = { price: 23_410_000n, posts: 2 };
    await tick(2_000);
    expect(r.getByTestId("launcher-token-steps").textContent).toContain("Price is live: $23.41 per 1M BONK");
    expect(r.getByTestId("launcher-unit").textContent).toContain("1,000,000 BONK");
    expect((r.getByTestId("launcher-oi") as HTMLInputElement).value).toBe("5000.5"); // never above the token's cap
    fireEvent.click(submit(r));
    const sent = (launch.mock.calls[0] as unknown as [{ initPrice: bigint; oracleClass: number; imBps: bigint; maxMoveBps: bigint; feed: { kind: string } }])[0];
    expect(sent).toMatchObject({ initPrice: 23_410_000n, oracleClass: 0, imBps: 2000n, maxMoveBps: 100n });
    expect(sent.feed.kind).toBe("pushfeed");
  });
  it("after 90 s without a price it says what is wrong and offers a retry that asks again", async () => {
    const r = await panel();
    chain = { price: 0n, posts: 1 };
    fireEvent.click(r.getByTestId(`token-pick-${good}`));
    await tick(91_000);
    expect(r.getByTestId("launcher-token-problem").textContent).toMatch(/Only 1 of 3 price sources have reported/);
    const reads = conn.getAccountInfoAndContext.mock.calls.length;
    await tick(10_000);
    expect(conn.getAccountInfoAndContext.mock.calls.length).toBe(reads); // stopped
    chain = { price: 23_410_000n, posts: 2 };
    fireEvent.click(r.getByTestId("launcher-token-retry"));
    await tick(100);
    expect(r.getByTestId("launcher-token-steps").getAttribute("data-phase")).toBe("live");
    expect(api.mock.calls.filter((c) => (c[1] as RequestInit)?.method === "POST")).toHaveLength(2);
  });
  it("a live price that cannot be read any more stops being launchable after 15 s, not after one failed read, and comes back", async () => {
    const r = await panel();
    chain = { price: 23_410_000n, posts: 2 };
    fireEvent.click(r.getByTestId(`token-pick-${good}`));
    await tick(2_100);
    expect(submit(r).disabled).toBe(false);
    const read = conn.getAccountInfoAndContext.getMockImplementation()!;
    conn.getAccountInfoAndContext.mockImplementation(async () => { throw new Error("429"); });
    await tick(10_000);
    expect(submit(r).disabled).toBe(false);
    await tick(8_000);
    expect(submit(r).disabled).toBe(true);
    conn.getAccountInfoAndContext.mockImplementation(read);
    await tick(2_100);
    expect(submit(r).disabled).toBe(false);
  });
  it("a server that never answers is not a dead spinner", async () => {
    const r = await panel();
    api.mockImplementationOnce(() => new Promise<Response>(() => {}));
    fireEvent.click(r.getByTestId(`token-pick-${good}`));
    await tick(91_000);
    expect(r.getByTestId("launcher-token-problem").textContent).toMatch(/has not answered/);
  });
  it("a copycat needs the mint ticked before it can be launched", async () => {
    flags = ["copycat"];
    const r = await panel();
    chain = { price: 23_410_000n, posts: 3 };
    fireEvent.click(r.getByTestId(`token-pick-${good}`));
    await tick(100);
    expect(submit(r).disabled).toBe(true);
    expect(r.getByTestId("launcher-mint-tick").parentElement!.textContent).toContain(good);
    fireEvent.click(r.getByTestId("launcher-mint-tick"));
    expect(submit(r).disabled).toBe(false);
  });
  it("the tick is for one token: picking another flagged one asks again", async () => {
    flags = ["copycat"];
    const r = await panel();
    chain = { price: 23_410_000n, posts: 3 };
    fireEvent.click(r.getByTestId(`token-pick-${good}`));
    await tick(100);
    fireEvent.click(r.getByTestId("launcher-mint-tick"));
    fireEvent.change(r.getByTestId("token-search"), { target: { value: "bonk" } });
    await tick(400);
    fireEvent.click(r.getByTestId(`token-pick-${other}`));
    await tick(100);
    expect((r.getByTestId("launcher-mint-tick") as HTMLInputElement).checked).toBe(false);
    expect(submit(r).disabled).toBe(true);
  });
  it("a feed account with no price yet is waiting, not live", async () => {
    const r = await panel();
    chain = { price: 0n, posts: 1 };
    fireEvent.click(r.getByTestId(`token-pick-${good}`));
    await tick(100);
    expect(r.getByTestId("launcher-token-steps").getAttribute("data-phase")).toBe("waiting");
  });
});

describe("a live price", () => {
  const read = (o: { paused?: boolean; at?: bigint; conf?: bigint }) => {
    const b = account(1_000_000n, 2, o.at ?? 990n);
    b[37] = o.paused ? 1 : 0; b.writeBigUInt64LE(o.conf ?? 0n, 16);
    return feedIsLive(readFeedAccount(b, 1000n), 1000n);
  };
  it("is not one that is paused, older than 150 slots or wider than 1.02%", () => {
    expect([read({}), read({ at: 850n }), read({ conf: 10_200n })]).toEqual([true, true, true]);
    expect([read({ paused: true }), read({ at: 849n }), read({ conf: 10_201n })]).toEqual([false, false, false]);
  });
});

describe("finishing a user token's launch", () => {
  it("asks for the feed again first (wakes a sleeping one)", async () => {
    const { useLauncher } = await vi.importActual<typeof import("@/hooks/lean/addons/useLauncher")>("@/hooks/lean/addons/useLauncher");
    const cfg = Keypair.generate().publicKey, store = memoryLaunchStore();
    const inputs = { feed: userLaunchFeed({ feed, mint: good, symbol: "BONK", displaySymbol: "1MBONK", unitExp: -12, tier: "thin", flags: [], oiCapUsd: 5000 }), initPrice: 1n, ...USER_LAUNCH, maxOi: 1n };
    const s = newLaunchSession(inputs, me.key as never); s.done[0] = true;
    saveLaunch(store, cfg, s);
    const ctx = { dep: { launcher: { cfg, program: cfg } }, conn: {}, lean: {} } as never;
    const h = renderHook(() => useLauncher(ctx, null, 1_000_000, store));
    await tick(100);
    expect(h.result.current.pending).not.toBeNull();
    api.mockClear();
    await act(async () => { await h.result.current.resume(); });
    expect(api.mock.calls.filter((c) => c[0] === "/api/lean/feeds" && (c[1] as RequestInit)?.method === "POST").map((c) => JSON.parse((c[1] as RequestInit).body as string))).toEqual([{ mint: good }]);
    h.unmount();
  });
});

describe("a launch that may still land", () => {
  it("Launch is off and the page says what to do, without claiming the market exists", async () => {
    Object.assign(L, { unsettled: true, pending: { inputs: { feed: { kind: "pushfeed" } } }, error: "Confirmation timeout: may still land." });
    try {
      const r = await panel();
      chain = { price: 23_410_000n, posts: 2 };
      fireEvent.click(r.getByTestId(`token-pick-${good}`));
      await tick(2_100);
      expect(submit(r).disabled).toBe(true);
      expect(r.getByTestId("launcher-resume")).toBeTruthy();
      expect(r.getByTestId("launcher-unsettled").textContent).toMatch(/not known yet/);
      expect(r.getByTestId("launcher-error").textContent).not.toMatch(/The market exists/);
    } finally { Object.assign(L, { unsettled: false, pending: null, error: null }); }
  });
});

describe("what the token service says", () => {
  const off = async () => new Response(JSON.stringify({ error: "not available on this deployment", off: true }), { status: 503 });
  it("a search that answers off shows its text and a retry that asks again", async () => {
    api.mockImplementationOnce(off);
    const r = await panel();
    expect(r.getByTestId("token-search-error").textContent).toContain("not available on this deployment");
    fireEvent.click(r.getByTestId("token-search-error").querySelector("button")!);
    await tick(400);
    expect(r.getByTestId("token-results")).toBeTruthy();
  });
  it.each<[number, object, string]>([
    [503, { error: "The list of price feeds is still loading. Try again in a few seconds." }, "still loading"],
    [503, { error: "Starting price feeds is not working right now. Try again in 10 minutes." }, "not working right now"],
    [503, { error: "This token cannot be checked right now." }, "cannot be checked right now"],
    [429, { error: "You can start 5 price feeds an hour. Try again later.", retryAfterSec: 90 }, "You can start 5 price feeds an hour. Try again later. Try again in 90 seconds."],
  ])("a feed request answered %s (%j) shows the server's words and a retry", async (status, body, words) => {
    const r = await panel();
    chain = { price: 23_410_000n, posts: 2 };
    api.mockImplementationOnce(async () => new Response(JSON.stringify(body), { status }));
    fireEvent.click(r.getByTestId(`token-pick-${good}`));
    await tick(100);
    expect(r.getByTestId("launcher-token-problem").textContent).toContain(words);
    fireEvent.click(r.getByTestId("launcher-token-retry"));
    await tick(100);
    expect(r.getByTestId("launcher-token-steps").getAttribute("data-phase")).toBe("live");
  });
});
