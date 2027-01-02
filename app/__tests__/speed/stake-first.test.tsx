// @vitest-environment happy-dom
/**
 * /stake's first picture: the server's frame holds the funds table with empty slots, the <head> script writes market, sum and share into them with the time they were read, the app keeps
 * that picture until its own reads are in, and then draws the same funds in the same order.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { SWRConfig } from "swr";
import { Keypair, PublicKey } from "@solana/web3.js";
import { tradingStateOf } from "@/lib/engine/addons/views/enable";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { Fund } from "@/lib/engine/addons/views/stake";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const h = vi.hoisted(() => ({ items: undefined as unknown[] | undefined, funds: [] as unknown[] }));
vi.mock("@/lib/engine/config", async (orig) => ({ ...(await orig<object>()), isLeanEngine: () => true }));
vi.mock("@/lib/engine/indexer-url", () => ({ indexerUrl: () => null }));
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/stake" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null, connected: false }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/views/stake", async (orig) => ({ ...(await orig<object>()), readFunds: async () => ({ funds: h.funds, unread: 0 }) }));
vi.mock("@/components/lean/app/pages/portfolio/names", () => ({ useNamed: () => () => ({ name: "M", mint: null, listed: true, per: 1n }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: false, caps: {}, ctx: {}, error: null } }),
  useLeanMarkets: () => ({ items: h.items, early: undefined, lpResults: [], pressCount: 0, busy: null, status: null, actionError: null, loaded: false, addonsError: null, error: null }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: null, quoteDecimals: 6, vault: null, tokenBalance: 0n }),
}));
import LeanStake from "@/components/lean/app/pages/LeanStake";
import { StakeFramePage } from "@/components/lean/app/StakeFrame";
import { bootScript, MAX_TOTAL_AGE_MS, SNAPSHOT_PATH } from "@/lib/engine/snapshot";
import { fundRows, FIRST_FUNDS } from "@/lib/engine/stake-first";

const U = 1_000_000n, FUNDS = `${SNAPSHOT_PATH}?funds=1`;
const item = (asset: string, status = 0) => {
  const address = Keypair.generate().publicKey;
  return { address, asset, label: asset, markPrice: 100n * U, funding: {} as never, relayCfg: PublicKey.default, limits: null, limitsInput: fixtureLimits, coreState: {} as never, status,
    riskCfg: address, position: null, nowSlot: 300n, creator: address, launchedBy: address, record: null, trading: tradingStateOf({ cfg: { lpAuth: address }, lpEquity: U }), margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n } } as unknown as MarketItem;
};
const fund = (it: MarketItem, money: bigint, over: Partial<Fund> = {}): Fund => ({ market: it.address, money, shareBps: 3_000n, payer: null, withdrawDelaySlots: 10n, cooldownSlots: 10n, shut: null, ...over });
const [sol, wif, bonk, dust] = [item("SOL"), item("WIF"), item("BONK"), item("DUST")];
const items = [sol, wif, bonk, dust], funds = [fund(wif, 2n * U), fund(bonk, 900n * U, { shut: "ending" }), fund(dust, 9_999n), fund(sol, 1_234n * U, { shareBps: null })];
const ids = (rows: { k: string }[]) => rows.map((r) => r.k), key = (it: MarketItem) => it.address.toBase58();

describe("the rows of the first picture", () => {
  it("the most money first; under a cent waits behind the press; an ended market's fund takes no stake and waits for the page; sums and shares as the page writes them", () => {
    const got = fundRows(funds, items);
    expect(got.funds).toEqual([{ k: key(sol), n: "SOL", m: "$1,234.00", s: "–" }, { k: key(wif), n: "WIF", m: "$2.00", s: "30%" }]);
    expect(got).toMatchObject({ away: 1, more: 1 });
  });
  it("where every fund is that small, none is put aside", () => { expect(fundRows([fund(dust, 1n)], items)).toMatchObject({ away: 0, funds: [{ m: "<$0.01" }] }); });
  it("a market that has no name of its own yet has an empty one, and no address stands in its place", () => {
    const nameless = { ...item(""), asset: undefined, label: "Market Ab3d" } as unknown as MarketItem;
    expect(fundRows([fund(nameless, U)], [nameless]).funds[0]!.n).toBe("");
  });
  it("a fund of a market that is not on the list is left out, as the page leaves it out", () => { expect(fundRows([fund(sol, U)], [wif]).funds).toEqual([]); });
  it(`at most ${FIRST_FUNDS} rows, and how many are still to come`, () => { const many = Array.from({ length: 30 }, (_, i) => item(`T${i}`)), got = fundRows(many.map((x) => fund(x, U)), many); expect(got.funds).toHaveLength(FIRST_FUNDS); expect(got.more).toBe(10); });
});

const win = window as unknown as { __LEAN_BOOT__?: Record<string, unknown> };
const rows = () => [...document.querySelectorAll<HTMLElement>("[data-early-fund]")];
const slot = (r: HTMLElement, what: string) => r.querySelector(`[data-early="${what}"]`)!.textContent;
const asof = () => document.querySelector("[data-early-funds-asof]")!.textContent, note = () => document.querySelector("[data-early-funds-note]")!.textContent;
/** the file as it arrives: read `old` ms before it was sent */
const answer = (old = 0, body: object = fundRows(funds, items)) => () => new Response(JSON.stringify({ v: 1, at: Date.now() - old, ...body }), { headers: { date: new Date().toUTCString(), age: "0" } });
async function open(reply: () => Response, { frame = true } = {}) {
  window.history.replaceState(null, "", "/stake");
  const get = vi.fn(async (u: string, _o?: RequestInit) => (u === FUNDS ? reply() : new Response("", { status: 404 })));
  vi.stubGlobal("fetch", get);
  new Function(bootScript(undefined))();
  if (frame) document.body.innerHTML = renderToString(<StakeFramePage />);
  if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(200); else await new Promise((r) => setTimeout(r, 50));
  return get;
}
const page = () => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}><LeanStake /></SWRConfig>);

beforeEach(() => { h.items = undefined; h.funds = funds; vi.stubGlobal("fetch", vi.fn(async () => new Response("{}"))); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); document.body.innerHTML = ""; delete win.__LEAN_BOOT__; window.history.replaceState(null, "", "/"); });

describe("the <head> script on /stake", () => {
  it("says nothing about a wallet that it can not know", () => { document.body.innerHTML = renderToString(<StakeFramePage />); expect(document.querySelector('[data-testid="stake-early-mine"]')!.textContent).toContain("Your stakes come with the page."); });
  it("writes the funds into the server's frame, with the time they were read; rows it has nothing for go", async () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date(2027, 0, 2, 14, 5, 30));
    const get = await open(answer(20_000));
    const shown = rows().filter((r) => r.style.display !== "none");
    expect(shown.map((r) => [slot(r, "n"), slot(r, "m"), slot(r, "s")])).toEqual([["SOL", "$1,234.00", "–"], ["WIF", "$2.00", "30%"]]);
    expect(shown[0]!.querySelector('[data-early="n"]')!.getAttribute("href")).toBe(`/trade/${key(sol)}`);
    expect(asof()).toBe("Read at 14:05"); expect(note()).toBe("1 more fund comes with the page. 1 fund with less than $0.01 not shown. ");
    expect(document.querySelector("[data-early-funds-asof]")!.hasAttribute("aria-busy")).toBe(false);
    expect(get.mock.calls.filter((c) => c[0] === FUNDS)).toHaveLength(1);
  });
  // after Back or a restored tab Safari answers a plain request from its store where it can, and the age in a stored answer's headers is the one it had then
  it("has the server answer for the funds every time", async () => {
    vi.useFakeTimers(); const get = await open(answer());
    expect(get.mock.calls.find((c) => c[0] === FUNDS)![1]).toMatchObject({ cache: "no-cache" });
  });
  it("says that some funds could not be read, where the server could not", async () => {
    vi.useFakeTimers(); await open(answer(0, { ...fundRows(funds, items), unread: true }));
    expect(asof()).toMatch(/, some missing$/); expect(note()).toContain("Some insurance funds could not be read.");
  });
  it.each([
    ["too old", answer(MAX_TOTAL_AGE_MS + 1_000)],
    ["refused", () => new Response("", { status: 503 })],
    ["nonsense", () => new Response("<html>")],
    ["half an answer", () => new Response(JSON.stringify({ v: 1, at: Date.now() }))],
    ["without a single row", answer(0, { funds: [], away: 0, more: 0 })],
  ])("an answer that is %s writes nothing: the frame goes on saying that it is loading", async (_, reply) => {
    vi.useFakeTimers(); await open(reply);
    expect(rows().map((r) => slot(r, "m"))).toEqual(rows().map(() => "")); expect(asof()).toBe("The list is loading.");
  });
  it("a node that never answers leaves the frame as it is", async () => {
    vi.useFakeTimers(); window.history.replaceState(null, "", "/stake"); vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {})));
    new Function(bootScript(undefined))(); document.body.innerHTML = renderToString(<StakeFramePage />); await vi.advanceTimersByTimeAsync(20_000);
    expect(asof()).toBe("The list is loading.");
  });
});

describe("the app on top of the first picture", () => {
  it("while its own reads are on the way it draws the picture again, with its read time, and no row of the app's own", async () => {
    await open(answer(), { frame: false });
    page();
    await waitFor(() => expect(slot(rows()[0]!, "m")).toBe("$1,234.00"));
    expect(asof()).toMatch(/^Read at \d\d:\d\d$/); expect(screen.queryByTestId("fund-row")).toBeNull();
  });
  it("a picture older than a page accepts is not drawn again", async () => {
    await open(answer(), { frame: false });
    (win.__LEAN_BOOT__!.fundsIn as { seenAt: number }).seenAt -= MAX_TOTAL_AGE_MS;
    page();
    expect(rows().map((r) => slot(r, "m"))).toEqual(rows().map(() => ""));
  });
  it("once the reads are in, the picture is gone and the page lists the same funds in the same order", async () => {
    h.items = items;
    page();
    await waitFor(() => expect(screen.getAllByTestId("fund-row")).toHaveLength(3));
    expect(screen.queryByTestId("stake-early-funds")).toBeNull(); expect(screen.queryByTestId("stake-early-asof")).toBeNull();
    expect(screen.getAllByTestId("fund-row").map((r) => r.getAttribute("data-market")).slice(0, 2)).toEqual(ids(fundRows(funds, items).funds));
  });
});
