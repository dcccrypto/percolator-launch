// @vitest-environment happy-dom
/** Round 1 on the repairs of visitors-1229: the list of tokens through the REAL client (lib/feeds/client.ts never throws), every loading page of the app, the wallet's line for every press, and whose press was left. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig, useSWRConfig } from "swr";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";
import type { FC } from "react";

const h = vi.hoisted(() => ({ relays: [] as unknown[], byKey: new Map<string, unknown>(), trades: [] as unknown[], app: null as any, items: [] as unknown[] | undefined, wallet: null as any, acct: null as any, flow: vi.fn() }));
vi.mock("next/navigation", async (o) => ({ ...(await o<object>()), useParams: () => ({}), usePathname: () => "/", useRouter: () => ({ push() {}, replace() {}, prefetch() {} }), useSearchParams: () => new URLSearchParams() }));
vi.mock("@percolator/lean", async (o) => { const m = await o<{ companions: Record<string, object> }>(); return { ...m, companions: { ...m.companions, feedRelay: { ...m.companions.feedRelay, parseRelayCfg: (b: Buffer) => h.byKey.get(b.toString()) } } }; });
vi.mock("@/lib/engine/scan", async (o) => ({ ...(await o<object>()), scanAccounts: async () => h.relays }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => h.wallet ?? { publicKey: null } }));
vi.mock("@/hooks/lean/useLeanIndexer", async (o) => ({ ...(await o<object>()), useIndexerTrades: () => ({ enabled: true, error: null, rows: h.trades }) }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanApp: () => h.app, useLeanMarkets: () => ({ items: h.items }), useLeanAccount: () => ({ wallet: h.acct, tokenBalance: h.acct ? 5_000_000_000n : null, actions: { busy: null }, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
vi.mock("@/lib/engine/addons/views/add-liquidity", async (o) => ({ ...(await o<object>()), addLiquidityFlow: (...a: unknown[]) => h.flow(...a) }));
vi.mock("@/lib/engine/addons/views/enable", async (o) => ({ ...(await o<object>()), readEnableChain: async () => ({ closed: false, stays: false, cfg: { lpAuth: h.wallet.publicKey }, walletBalance: 5_000_000_000n }) }));
/** plan, then the wallet, then the network: as send.ts does it */
vi.mock("@/lib/engine/send", async (o) => ({ ...(await o<object>()), sendWithRetry: async (a: { plan(): Promise<unknown>; wallet: { signTransaction(t: unknown): Promise<unknown> } }) => { const plan = await a.plan(); await a.wallet.signTransaction({}); return { signature: "sig", plan }; } }));

import { companions } from "@percolator/lean";
import { SeatClose, SeatTicket } from "@/components/lean/addons/SeatTicket";
import { AddLiquidity } from "@/components/lean/app/pages/creator/AddLiquidity";
import { History } from "@/components/lean/app/pages/portfolio/History";
import { DataTable, Rows } from "@/components/lean/kit";
import { Toaster, __clearToastsForTest } from "@/components/lean/kit/toast";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import { __setEngineForTest } from "@/lib/engine/config";
import { runPlan } from "@/lib/engine/addons/context";
import { forgetNames } from "@/lib/engine/addons/views/known-names";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { tellAsked } from "@/lib/engine/wallet-words";
import { resetFeedCache } from "@/lib/feeds/client";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const key = () => Keypair.generate().publicKey, wait = (ms = 60) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const prog = key(), feed = key(), mk = key(), at = mk.toBase58(), text = (id: string) => screen.getByTestId(id).textContent ?? "";
const spoken = () => [...document.querySelectorAll('[data-testid^="toast"], [role="alert"], [role="status"]')].map((x) => x.textContent).join(" ");
beforeEach(() => { vi.clearAllMocks(); resetFeedCache(); forgetNames(); h.items = []; h.wallet = null; h.acct = null; h.app = { addons: { ctx: { conn: { rpcEndpoint: `x${Math.random()}`, getMultipleAccountsInfo: async (a: unknown[]) => a.map(() => null) }, dep: { feedRelay: prog } }, caps: { tokenMarkets: {} }, loaded: true } }; });
afterEach(() => { cleanup(); act(() => __clearToastsForTest()); __setEngineForTest(null); vi.unstubAllGlobals(); vi.unstubAllEnvs(); window.localStorage.clear(); window.sessionStorage.clear(); });

describe("F1: a list of tokens that was never readable is no answer, neither on the page nor in the file", () => {
  const trade = { slab_address: at, side: "long", size: "2000000", price: 1.5, fee: 0, tx_signature: "s1", asset_index: 0, leg_index: 0, is_liquidation: false, created_at: new Date().toISOString(), kind: "trade", trader: "me" };
  const list = (f: PublicKey, more: object = {}) => ({ program: "p", set: "s", feeds: [{ feed: f.toBase58(), mint: key().toBase58(), symbol: "RAY", displaySymbol: "RAY", unitExp: -6, tier: "A", flags: [] }], ...more });
  const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status });
  let file: Blob | null = null, tokens: () => Promise<Response>; const saved = { make: URL.createObjectURL, drop: URL.revokeObjectURL };
  beforeEach(() => {
    file = null; h.trades = [trade]; h.byKey.set("1", { market: mk, sourceAccount: feed, sourceType: companions.feedRelay.USER_MARKET.relay.sourceType }); h.relays = [{ pubkey: key(), account: { data: Buffer.from("1") } }];
    vi.stubEnv("NEXT_PUBLIC_LEAN_INDEXER_URL", "https://index.test"); URL.createObjectURL = (b) => { file = b as Blob; return "blob:x"; }; URL.revokeObjectURL = () => {};
    vi.stubGlobal("fetch", async (u: string) => (String(u).includes("/lean/trades") ? json({ trades: [trade] }) : tokens()));
  });
  afterEach(() => { URL.createObjectURL = saved.make; URL.revokeObjectURL = saved.drop; });
  const show = async () => { const r = render(<SWRConfig value={{ provider: () => new Map(), errorRetryInterval: 5_000 }}><History trader="me" /><Toaster /></SWRConfig>); await wait(); return r; };
  const row = () => text("lean-portfolio-history-row"), take = async () => { await act(async () => { fireEvent.click(screen.getByTestId("history-export")); }); await wait(); return file ? (await file.text()).split("\r\n")[1]! : "no file"; };
  const NO = "Your history could not be read. Try again.";
  it.each([["503", () => json({ error: "busy" }, 503)], ["429", () => json({}, 429)], ["nothing", () => { throw new TypeError("Failed to fetch"); }], ["500 with a page", () => new Response("<html>", { status: 500 })], ["200 and no list", () => json({ ok: true })]] as const)("its server answers %s", async (_, answer) => {
    tokens = async () => answer(); await show(); expect(row()).toContain("Loading…"); expect(row()).not.toMatch(/Older market|Unnamed market/); expect(await take()).toBe("no file"); expect(document.body.textContent).toContain(NO);
  });
  it("a listed market without a word for it is not 'Unnamed' then either", async () => {
    h.items = [{ address: mk, asset: null, official: false, label: "Market 7xKq…1a" }]; tokens = async () => json({}, 503); await show(); expect(row()).toContain("Loading…"); expect(row()).not.toContain("Unnamed"); expect(await take()).toBe("no file");
  });
  it("once it can be read, the name stands there and in the file", async () => {
    tokens = async () => json({}, 503); const r = await show(); expect(row()).toContain("Loading…"); r.unmount(); resetFeedCache(); tokens = async () => json(list(feed)); await show(); expect(row()).toContain("RAY"); expect(await take()).toContain(",RAY,");
  });
  it("only an older copy is there: it names what it knows, and says nothing about the rest", async () => {
    window.localStorage.setItem("percolator:lean:feeds:v1", JSON.stringify(list(key()))); tokens = async () => json({}, 503); const r = await show(); expect(row()).toContain("Loading…"); expect(await take()).toBe("no file");
    r.unmount(); resetFeedCache(); window.localStorage.setItem("percolator:lean:feeds:v1", JSON.stringify(list(feed))); await show(); expect(row()).toContain("RAY"); expect(await take()).toContain(",RAY,");
  });
  it("a feed that the list cannot speak of yet: the same", async () => { tokens = async () => json(list(key(), { unread: [feed.toBase58()] })); await show(); expect(row()).toContain("Loading…"); expect(await take()).toBe("no file"); });
  it("control: a list that is known to be empty, or to lack it, is an answer", async () => {
    tokens = async () => json({ off: true }, 503); const r = await show(); expect(row()).toContain("Older market"); expect(await take()).toContain(",Older market,"); r.unmount(); resetFeedCache(); file = null; tokens = async () => json(list(key())); await show(); expect(row()).toContain("Older market"); expect(await take()).toContain(",Older market,");
  });
  it("what a full answer has said once stays said when a later one falls short", async () => {
    const { useOldNames } = await import("@/hooks/lean/addons/useMarketNames"), seen: unknown[] = []; let more = [at]; const X = () => { const n = useOldNames(h.app.addons.ctx, more); seen.push(n(at)); return null; }, ui = () => <SWRConfig value={{ provider: () => new Map() }}><X /></SWRConfig>;
    tokens = async () => json(list(key())); const r = render(ui()); await wait(); expect(seen.at(-1)).toBeNull(); resetFeedCache(); tokens = async () => json({}, 503); more = [at, key().toBase58()]; seen.length = 0; r.rerender(ui()); await wait(); expect(new Set(seen)).toEqual(new Set([null]));
  });
  /** the hook alone, its reads asked again at once instead of after a minute */
  const asks = async () => {
    const { useOldNames } = await import("@/hooks/lean/addons/useMarketNames"), seen: unknown[] = []; let again!: () => Promise<unknown>;
    const X = () => { const n = useOldNames(h.app.addons.ctx, [at]), { mutate } = useSWRConfig(); again = () => mutate(() => true); seen.push(n(at)); return null; }; render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><X /></SWRConfig>);
    return { seen, later: async (t: typeof tokens) => { resetFeedCache(); tokens = t; seen.length = 0; await act(async () => { await again(); }); await wait(30); } };
  };
  it("a short answer first, the full one on the same page later: the name comes, without a reload", async () => {
    tokens = async () => json(list(key(), { unread: [feed.toBase58()] })); const p = await asks(); await wait(300); expect(p.seen.at(-1)).toBeUndefined();
    await p.later(async () => json(list(feed))); expect(p.seen.at(-1)).toMatchObject({ name: "RAY" });
  });
  it("the same, and nobody knows it: that is said then", async () => { tokens = async () => json(list(key(), { unread: [feed.toBase58()] })); const p = await asks(); await wait(300); expect(p.seen.at(-1)).toBeUndefined(); await p.later(async () => json(list(key()))); expect(p.seen.at(-1)).toBeNull(); });
  it("a full answer first, a short one later: what was said stays said", async () => {
    tokens = async () => json(list(key())); const p = await asks(); await wait(300); expect(p.seen.at(-1)).toBeNull(); await p.later(async () => json(list(key(), { unread: [feed.toBase58()] }))); expect(p.seen).not.toContain(undefined);
  });
});

describe("F2: no page of the app is a box without a word while it is on its way", () => {
  const root = resolve(__dirname, "../../app"), files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${d}/${e.name}`) : e.name === "loading.tsx" ? [`${d}/${e.name}`] : []));
  const all = files(root).map((f) => f.slice(root.length + 1));
  it("every route that has a loading page is looked at", () => { expect(all.length).toBeGreaterThanOrEqual(15); });
  it.each(all)("%s", async (f) => {
    __setEngineForTest("lean"); const Page = ((await import(`../../app/${f}`)) as { default: FC }).default, r = render(<Page />); expect(r.container.textContent).toMatch(/loading/i);
    // /portfolio's first picture holds two sentences and the style shows one (components/lean/app/PortfolioFrame.tsx): the loading words where a wallet is remembered, else the page's own "Connect a wallet"
    if (f.startsWith("portfolio")) { expect(r.container.querySelector(".k-known")!.textContent).toBe("Your portfolio is loading."); expect(r.container.querySelector(".k-visitor")!.textContent).toContain("Connect a wallet to see your portfolio."); }
  });
  it("rows and tables that nobody gave a word say it by themselves, once", () => {
    const r = render(<Rows n={3} />); expect(r.container.textContent).toBe("Loading…"); r.unmount();
    const t = render(<DataTable label="Vaults" rows={undefined} columns={[{ id: "a", label: "Name", cell: () => "x" }, { id: "b", label: "Vault", cell: () => "y" }]} rowKey={() => "k"} loading={3} />); expect(t.container.querySelector("tbody")!.textContent).toBe("Loading…");
  });
});

describe("F3, F4, F8: the wallet is named while it is asked, by every press and on every button", () => {
  it.each(["Adding to your vault…", "Settling what others left open…", "Opening the market…"])("%s", async (label) => {
    const said: string[] = [], d = { ctx: { conn: {}, lean: { isTransientError: () => true } }, wallet: { publicKey: key(), signTransaction: async (t: unknown) => { said.push("(asked)"); return t; } }, onStatus: (t: string) => said.push(t) } as never;
    await runPlan(d, label, async () => { said.push("(planned)"); return { label: "x" } as never; }); expect(said).toEqual([label, "(planned)", "Waiting for your wallet…", "(asked)", label]);
  });
  it.each(["signTransaction", "signAndSendTransaction", "signAllTransactions"])("a wallet that is asked through %s", async (how) => {
    const said: string[] = [], w = tellAsked({ publicKey: key(), [how]: async (x: unknown) => { said.push("in the wallet"); return x; } }, () => said.push("asked"), () => said.push("answered")) as unknown as Record<string, (x: unknown) => Promise<unknown>>;
    expect(await w[how]!("tx")).toBe("tx"); expect(said).toEqual(["asked", "in the wallet", "answered"]);
    const no = tellAsked({ publicKey: key(), [how]: async () => { throw new Error("no"); } }, () => said.push("asked"), () => said.push("answered")) as unknown as typeof w; said.length = 0; await expect(no[how]!("tx")).rejects.toThrow("no"); expect(said).toEqual(["asked"]);
  });
  const U = 1_000_000n, P = fixtureLimits.market.markPrice, item = { address: key(), label: "WIF", asset: "WIF", markPrice: P, limitsInput: fixtureLimits, limits: { spreadBps: 100n, roomBuy: 1_000n * U, roomSell: 1_000n * U }, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, riskCfg: key(), bySeat: true, funding: { kind: "none" }, trading: { stage: "ready" } } as unknown as MarketItem;
  it("closing from a browser that may not trade yet: the button says what the toast says", () => {
    const SeatCloseProbe = ({ status }: { status: object | null }) => <SeatClose it={item} d={CLOSING(status)} />, r = render(<SeatCloseProbe status={{ tone: "busy", text: "Preparing…" }} />); expect(text("seat-close")).toContain("Closing");
    r.rerender(<SeatCloseProbe status={{ tone: "busy", text: "Waiting for your wallet…", wallet: true }} />); expect(text("seat-close")).toContain("Confirm in wallet"); r.rerender(<SeatCloseProbe status={{ tone: "busy", text: "Approved. Sending…" }} />); expect(text("seat-close")).toContain("Closing"); r.unmount();
    render(<SeatTicket it={item} d={CLOSING({ tone: "busy", text: "Waiting for your wallet…", wallet: true })} buys setBuys={() => {}} onClose={() => {}} />); expect(text("seat-open-close")).toContain("Confirm in wallet"); cleanup(); render(<SeatTicket it={item} d={CLOSING(null)} buys setBuys={() => {}} onClose={() => {}} />); expect(text("seat-open-close")).toContain("Closing");
  });
  const at0 = key(), CLOSING = (status: object | null) => ({ view: { address: at0, seat: { asked: false, askTime: 0n, askSlot: 990n, ownSlot: 990n, askQty: 1n << 63n, keys: [], portfolio: at0 }, account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: [{ side: "long", size: 10n * U, notional: 10n * P, pnl: 0n }] } }, readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U }, mayTrade: false, knows: true, myKey: null, busy: "close", status, close: async () => true, askClose: async () => true }) as unknown as SeatDesk;
  it("a trusted browser: the button of an order never runs ahead of its toast", () => {
    h.wallet = { publicKey: key(), connected: true, signTransaction: async () => {} }; h.acct = h.wallet.publicKey;
    const d = (status: object | null) => ({ ...CLOSING(status), mayTrade: true, busy: "buy" }) as unknown as SeatDesk, ui = (status: object | null) => <SeatTicket it={item} d={d(status)} buys setBuys={() => {}} />, r = render(ui({ tone: "busy", text: "Preparing…" }));
    expect(text("seat-submit")).not.toContain("Sending"); expect(text("seat-submit")).toContain("Preparing"); r.rerender(ui({ tone: "busy", text: "Approved. Sending…" })); expect(text("seat-submit")).toContain("Sending");
  });
  it("adding to the vault: the button too", async () => {
    h.wallet = { publicKey: key(), signTransaction: async () => {} }; let step!: (s: string) => void, over!: (x: unknown) => void; h.flow.mockImplementation((d: { onStatus: (s: string) => void }) => { step = d.onStatus; return new Promise((y) => { over = y; }); });
    render(<SWRConfig value={{ provider: () => new Map() }}><AddLiquidity ctx={h.app.addons.ctx} wallet={h.wallet.publicKey} market={mk} after={() => {}} /></SWRConfig>); await wait(); fireEvent.change(screen.getByTestId("add-liquidity-amount"), { target: { value: "15" } }); fireEvent.click(screen.getByTestId("add-liquidity-submit")); await wait(5);
    act(() => step("Adding to your vault…")); expect(text("add-liquidity-submit")).toContain("Adding"); act(() => step("Waiting for your wallet…")); expect(text("add-liquidity-submit")).toContain("Confirm in wallet"); act(() => step("Adding to your vault…")); expect(text("add-liquidity-submit")).toContain("Adding"); act(() => step("Waiting for your wallet…")); await act(async () => { over({ signature: "s" }); });
    // the next press starts anew, whatever the last one ended on
    await wait(); fireEvent.change(screen.getByTestId("add-liquidity-amount"), { target: { value: "16" } }); fireEvent.click(screen.getByTestId("add-liquidity-submit")); await wait(5); expect(h.flow).toHaveBeenCalledTimes(2); expect(text("add-liquidity-submit")).toContain("Adding"); expect(text("add-liquidity-submit")).not.toContain("Confirm"); await act(async () => { over({ signature: "s" }); });
  });
});

describe("F5, F6: whose press was left, and a page that comes back as it was", () => {
  const A = key(), B = key(), kept = () => Array.from({ length: window.sessionStorage.length }, (_, i) => window.sessionStorage.key(i)!).filter((x) => x.startsWith("pco-press"));
  const note = (of: string, title: string, when = Date.now()) => window.sessionStorage.setItem(`pco-press:${of}`, JSON.stringify({ by: "an earlier page", title, at: when }));
  /** a page load of its own */
  const load = async () => { vi.resetModules(); const [l, t] = await Promise.all([import("@/components/lean/app/terminal/LeftPress"), import("@/components/lean/kit/toast")]), T = t.Toaster, L = l.LeftPress, ui = () => <><L /><T /></>, r = render(ui()); await wait(20); return { ...l, as: async (w: PublicKey | null) => { h.wallet = w && { publicKey: w }; r.rerender(ui()); await wait(20); }, end: () => act(() => t.__clearToastsForTest()) }; };
  const back = (persisted: boolean) => act(() => { const e = new Event("pageshow"); Object.defineProperty(e, "persisted", { value: persisted }); window.dispatchEvent(e); });
  it("nobody hears of it before a wallet is there, another wallet never, its own once", async () => {
    note(`${A.toBase58()}/m/1`, "Buy $15 WIF"); const p = await load(); expect(spoken()).toBe(""); await p.as(B); expect(document.body.textContent).not.toMatch(/WIF|left the page/); expect(kept()).toHaveLength(1);
    await p.as(A); expect(document.body.textContent).toContain("Buy $15 WIF"); expect(document.body.textContent).toContain(p.LEFT_TEXT); expect(kept()).toEqual([]); await p.as(B); expect(document.body.textContent).not.toMatch(/WIF|left the page/); await p.as(A); expect(document.body.textContent).not.toMatch(/WIF|left the page/); p.end();
  });
  it("a wallet that is away for a moment does not take the word away", async () => { note(`${A.toBase58()}/m/1`, "Buy $15 WIF"); const p = await load(); await p.as(A); await p.as(null); expect(document.body.textContent).toContain("Buy $15 WIF"); await p.as(A); expect(document.body.textContent).toContain("Buy $15 WIF"); p.end(); });
  it("another wallet's old note is cleared away, its young one waits", async () => { note(`${A.toBase58()}/m/1`, "Old", Date.now() - 11 * 60_000); note(`${A.toBase58()}/m/2`, "Young"); const p = await load(); await p.as(B); expect(kept()).toEqual([`pco-press:${A.toBase58()}/m/2`]); p.end(); });
  it("Back brings an earlier page back as it was: it tells what was left since", async () => {
    const p = await load(); await p.as(A); note(`${A.toBase58()}/m/1`, "Buy $15 WIF"); back(false); await wait(5); expect(document.body.textContent).not.toContain("WIF"); back(true); await wait(5); expect(document.body.textContent).toContain("Buy $15 WIF"); expect(kept()).toEqual([]); p.end();
  });
  it("two presses left in one market: both lines go with the wallet, and both when their market answers", async () => {
    const two = () => { note(`${A.toBase58()}/m/order`, "Buy $15 WIF"); note(`${A.toBase58()}/m/close`, "Close WIF"); }; two(); const p = await load(); await p.as(A); expect(document.body.textContent).toContain("Buy $15 WIF"); expect(document.body.textContent).toContain("Close WIF");
    await p.as(B); await wait(300); expect(document.body.textContent).not.toMatch(/WIF|left the page/); await p.as(A); two(); back(true); await wait(5); expect(document.body.textContent).toContain("Close WIF"); act(() => p.knownNow(`${A.toBase58()}/m`)); await wait(300); expect(document.body.textContent).not.toMatch(/WIF|left the page/); p.end();
  });
  it("who knows better before it was said: it is not said any more", async () => { note(`${A.toBase58()}/m/1`, "Buy $15 WIF"); note(`${A.toBase58()}/n/1`, "Buy $5 RAY"); const p = await load(); act(() => p.knownNow(`${A.toBase58()}/m`)); await p.as(A); expect(document.body.textContent).not.toContain("WIF"); expect(document.body.textContent).toContain("RAY"); p.end(); });
});
