// @vitest-environment happy-dom
/** Create panel with any token: picker ok / refused, the live steps (waiting, live, timeout + retry), and the mint tick on a flagged token. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { act, cleanup, fireEvent, render, renderHook } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { CreateMarketPanel } from "@/components/lean/addons/CreateMarketPanel";
import { SEARCH_AGAIN_MS } from "@/components/lean/addons/TokenPicker";
import { FEED_AGAIN_MS } from "@/hooks/lean/addons/useUserFeed";
import { feedCatchUp, feedIsLive, readFeedAccount, resetFeedCache } from "@/lib/feeds/client";
import { memoryLaunchStore, saveLaunch } from "@/lib/engine/addons/launcher/store";
import { newLaunchSession, userLaunchFeed, USER_LAUNCH } from "@/lib/engine/addons/launcher/plans";

const launch = vi.fn(async () => null);
const L = {
  markets: [], feeds: [{ label: "BTC / USD", symbol: "BTC", feed: Keypair.generate().publicKey, feedType: 1, feedId: Buffer.alloc(32, 1), shard: 0 }],
  cfg: { minTradeFeeBps: 0n, protocolBps: 1000n, bufferBps: 1000n, lpBps: 1000n }, gate: null, marks: { BTC: 100_000_000_000n }, publishTimes: { BTC: Math.floor(Date.now() / 1000) },
  refresh: async () => {}, error: null, busy: false, status: null, pending: null, last: null, waiting: null, cancelWait: () => {}, watchFeed: () => {}, launch, resume: async () => null,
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
/** what the next searches answer, instead of the results */
const searches: (() => Promise<Response>)[] = [];
const answers = async (url: string, init?: RequestInit) => {
  if (url.startsWith("/api/lean/tokens") && searches.length) return searches.shift()!();
  if (url.startsWith("/api/lean/tokens")) return new Response(JSON.stringify({ results: [token(good, "BONK", "ok", flags), token(other, "BONK2", "ok", flags), token(bad, "RUG", "refused", ["new"], ["This token's pools hold $8,200. A market needs at least $25,000."])] }));
  if (init?.method === "POST") return new Response(JSON.stringify({ status: "created", feed, mint: good, symbol: "BONK", displaySymbol: "1MBONK", unitExp: -12, tier: "thin", flags, oiCapUsd: 5000.5 }));
  return new Response("{}", { status: 500 });
};
const api = vi.fn(answers);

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
beforeEach(() => { vi.useFakeTimers(); resetFeedCache(); searches.length = 0; flags = []; chain = null; launch.mockClear(); api.mockClear(); vi.stubGlobal("fetch", api); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("token picker", () => {
  it("says so instead of offering a search when this deployment has no price feeds for other tokens; a list that cannot be read hides nothing", async () => {
    const list = (status: number, body: object) => api.mockImplementation(async (url: string, init?: RequestInit) => (url === "/api/lean/feeds" && !init?.method ? new Response(JSON.stringify(body), { status }) : answers(url, init)));
    const open = async () => { const r = render(<CreateMarketPanel ctx={{ dep: { feedRelay: null }, conn } as never} />); await tick(400); return r; };
    try {
      list(503, { error: "not available on this deployment", off: true });
      const r = await open(); expect(r.queryByTestId("token-search")).toBeNull(); expect(r.getByTestId("token-search-off").textContent).toMatch(/BTC, SOL and ETH/); r.unmount();
      resetFeedCache(); list(503, { error: "The list of price feeds is still loading. Try again shortly.", incomplete: true });
      const s = await open(); expect(s.getByTestId("token-search")).toBeTruthy(); expect(s.queryByTestId("token-search-off")).toBeNull();
    } finally { api.mockImplementation(answers); }
  });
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
  it("a feed that slept while its token moved: Launch waits while the price walks to the market, and says how long", async () => {
    const r = await panel();
    chain = { price: 11_500_000n, posts: 3 }; // the market is at 23.00
    fireEvent.click(r.getByTestId(`token-pick-${good}`));
    await tick(100);
    const steps = () => r.getByTestId("launcher-token-steps");
    expect(steps().getAttribute("data-phase")).toBe("catching-up");
    expect(steps().textContent).toContain("The price is catching up with the market: $11.50 per 1M BONK now, about $23.00 per 1M BONK on the market. It moves at most 10% a minute, so about 8 more minutes");
    expect(r.getByTestId("launcher-problems").textContent).toMatch(/would start on an old price/);
    expect(submit(r).disabled).toBe(true);
    await tick(100_000); // longer than the wait for a first price: this one is on its way
    expect(steps().getAttribute("data-phase")).toBe("catching-up");
    chain = { price: 21_900_000n, posts: 3 }; // 4.8 % below
    await tick(2_000);
    expect(steps().getAttribute("data-phase")).toBe("live"); expect(submit(r).disabled).toBe(false);
  });
  it("while catching up the market price is asked for again every 30 s; one it cannot refresh holds nothing up after 5 minutes", async () => {
    const r = await panel(), searches = () => api.mock.calls.filter(([u]) => String(u).includes(`q=${good}`)).length;
    chain = { price: 11_500_000n, posts: 3 };
    fireEvent.click(r.getByTestId(`token-pick-${good}`));
    await tick(100); expect(searches()).toBe(0);
    api.mockImplementationOnce(async () => new Response(JSON.stringify({ results: [{ ...token(good, "BONK", "ok", []), priceUsd: 0.0000115 }] })));
    await tick(34_000);
    expect(searches()).toBe(1); expect(r.getByTestId("launcher-token-steps").getAttribute("data-phase")).toBe("live"); // the token fell back to the feed's price
    cleanup();
    const q = await panel(); fireEvent.click(q.getByTestId(`token-pick-${good}`)); await tick(100);
    api.mockImplementation(async (url: string) => new Response("{}", { status: 503 }));
    for (let i = 0; i < 40; i++) { await tick(1_000); expect(q.getByTestId("launcher-token-steps").getAttribute("data-phase")).toBe("catching-up"); } // it does not fall back in between
    await tick(250_000); expect(q.getByTestId("launcher-token-steps").getAttribute("data-phase")).toBe("catching-up");
    await tick(12_000); expect(q.getByTestId("launcher-token-steps").getAttribute("data-phase")).toBe("live");
    api.mockImplementation(answers);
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
    searches.push(off);
    const r = await panel();
    expect(r.getByTestId("token-search-error").textContent).toContain("not available on this deployment");
    fireEvent.click(r.getByTestId("token-search-error").querySelector("button")!);
    await tick(400);
    expect(r.getByTestId("token-results")).toBeTruthy();
  });
  it("a busy search is asked again by itself and says so; after the last try there is a button", async () => {
    const busy = async () => new Response(JSON.stringify({ error: "Token search is not answering right now. Try again shortly." }), { status: 503 });
    searches.push(busy);
    const r = await panel();
    expect(r.getByTestId("token-search-busy").textContent).toMatch(/Still searching/); expect(r.queryByTestId("token-search-error")).toBeNull();
    await tick(SEARCH_AGAIN_MS[0]! + 100);
    expect(r.getByTestId("token-results")).toBeTruthy(); expect(r.queryByTestId("token-search-busy")).toBeNull();
    for (let i = 0; i <= SEARCH_AGAIN_MS.length; i++) searches.push(i % 2 ? busy : async () => { throw new TypeError("network"); });
    fireEvent.change(r.getByTestId("token-search"), { target: { value: "WIFFY" } }); await tick(400);
    const before = api.mock.calls.length;
    for (const ms of SEARCH_AGAIN_MS) { expect(r.getByTestId("token-search-busy")).toBeTruthy(); await tick(ms + 100); }
    expect(api.mock.calls.length - before).toBe(SEARCH_AGAIN_MS.length);
    expect(r.getByTestId("token-search-error").querySelector("button")).toBeTruthy();
    await tick(60_000); expect(api.mock.calls.length - before).toBe(SEARCH_AGAIN_MS.length);
  });
  it("typing something else ends the asking for the old words", async () => {
    searches.push(async () => new Response("{}", { status: 502 }));
    const r = await panel(), asked = () => api.mock.calls.filter(([u]) => String(u).includes("/tokens")).map(([u]) => String(u).split("q=")[1]);
    const old = asked().at(-1); fireEvent.change(r.getByTestId("token-search"), { target: { value: "OTHER" } }); await tick(30_000);
    expect(asked().filter((q) => q === old)).toHaveLength(1); expect(asked().at(-1)).toBe("OTHER");
  });
  it("a feed request the server could not answer is made again by itself; after the last try its words and a retry are shown", async () => {
    const busy = async () => new Response(JSON.stringify({ error: "This token cannot be checked right now, so its price feed was not woken. Try again shortly." }), { status: 503 });
    const r = await panel(), asked = () => api.mock.calls.filter(([, i]) => (i as RequestInit | undefined)?.method === "POST").length;
    chain = { price: 23_410_000n, posts: 2 };
    api.mockImplementationOnce(busy); fireEvent.click(r.getByTestId(`token-pick-${good}`)); await tick(100);
    expect(r.queryByTestId("launcher-token-problem")).toBeNull();
    await tick(FEED_AGAIN_MS[0]! + 100); expect(asked()).toBe(2);
    expect(r.getByTestId("launcher-token-steps").getAttribute("data-phase")).toBe("live");
    cleanup(); api.mockClear(); const again = await panel();
    api.mockImplementation(async (url: string, init?: RequestInit) => (init?.method === "POST" ? busy() : answers(url, init)));
    fireEvent.click(again.getByTestId(`token-pick-${good}`)); await tick(100);
    for (const ms of FEED_AGAIN_MS) await tick(ms + 100);
    expect(asked()).toBe(1 + FEED_AGAIN_MS.length); expect(again.getByTestId("launcher-token-problem").textContent).toContain("cannot be checked right now");
    await tick(60_000); expect(asked()).toBe(1 + FEED_AGAIN_MS.length); api.mockImplementation(answers);
  });
  it.each<[number, object, string]>([
    [503, { error: "Starting price feeds is not working right now. Try again in 10 minutes." }, "not working right now"],
    [503, { error: "The price feed could not be created. Try again shortly." }, "could not be created"],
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

describe("feedCatchUp", () => {
  it("compares per market unit, 5 % either way is there, and counts minutes at 10 % each", () => {
    expect(feedCatchUp(95_000_000n, 100, -6)).toBeNull(); expect(feedCatchUp(94_999_999n, 100, -6)).toEqual({ market: 100_000_000n, minutes: 1 });
    expect(feedCatchUp(105_000_000n, 100, -6)).toBeNull(); expect(feedCatchUp(200_000_000n, 100, -6)).toEqual({ market: 100_000_000n, minutes: 7 });
    expect(feedCatchUp(23_000_000n, 0.000023, -12)).toBeNull(); expect(feedCatchUp(46_000n, 0.000023, -9)?.market).toBe(23_000n);
    expect(feedCatchUp(1n, null, -6)).toBeNull(); expect(feedCatchUp(1n, 0, -6)).toBeNull();
  });
});
