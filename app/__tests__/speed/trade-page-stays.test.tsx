// @vitest-environment happy-dom
/** The trade page that stands keeps standing while its market is read anew: an open order sheet and the amount in it stay, and nothing can be ordered meanwhile */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { RX_DEPOSIT, tradingStateOf } from "@/lib/engine/addons/views/enable";
import { limitsView } from "@/lib/engine/addons/views/limits";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "../engine/addons/limits-fixture";
import { page, seatDesk } from "../engine/helpers/trade-page";

const h = vi.hoisted(() => ({ path: "/trade", desk: null as unknown, off: null as unknown, sent: 0, sides: [] as boolean[], adapter: {} as object | null, got: [] as unknown[] }));
vi.mock("@/components/lean/app/LeanAppProvider", async () => { const p = (await import("../engine/helpers/trade-page")).provider(); return { ...p, useLeanApp: () => ({ ...p.useLeanApp(), adapter: h.adapter }) }; });
vi.mock("@/hooks/useWalletCompat", async () => (await import("../engine/helpers/trade-page")).walletCompat());
vi.mock("@/components/lean/app/trade/LeanChart", async () => (await import("../engine/helpers/trade-page")).chart());
vi.mock("@/hooks/lean/useIndexStats", async (o) => (await import("../engine/helpers/trade-page")).indexStats(o as never));
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => h.path }));
vi.mock("@/hooks/useTokenChart", () => ({ useTokenChart: () => ({ candles: [] }) }));
vi.mock("@/hooks/lean/useEntryPrices", () => ({ useEntryPrices: () => () => null }));
vi.mock("@/hooks/lean/useLeanIndexer", async (o) => ({ ...(await o<object>()), useIndexerEvents: () => ({ rows: [], error: null, enabled: true }), useIndexerTrades: () => ({ rows: [], error: null, enabled: true }) }));
vi.mock("@/hooks/lean/addons/useSeat", async (o) => ({ ...(await o<object>()), useSeat: (_: unknown, it: unknown) => { h.got.push(it); return it ? h.desk : h.off; } }));
import LeanTrade from "@/components/lean/app/pages/LeanTrade";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { MAX_TOTAL_AGE_MS } from "@/lib/engine/snapshot";
import { openingItem } from "@/lib/engine/addons/launcher/just-launched";

const HOLD = 20_000, U = 1_000_000n, P = fixtureLimits.market.markPrice, k = () => Keypair.generate().publicKey, me = k(), A = k(), B = k();
const market = (address: typeof A, asset: string, o: object = {}) => ({ address, label: asset, asset, displaySymbol: asset, markPrice: P, bySeat: true, limitsInput: fixtureLimits, limits: limitsView(fixtureLimits), margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, riskCfg: k(), relayCfg: null, position: null, status: 0,
  funding: { kind: "none", rule: "" }, trading: tradingStateOf({ cfg: { rxLong: me, rxShort: me, lpAuth: me }, lpEquity: 1000n * U, rx: { long: RX_DEPOSIT, short: RX_DEPOSIT } } as never), nowSlot: 1000n, oracle: { dtSlots: 1n, maxStalenessSlots: 1000n }, ...o }) as unknown as MarketItem;
const live = [market(A, "AAA"), market(B, "BBB")], saved = (ageMs: number) => ({ items: undefined, early: live, earlyAt: Date.now() - ageMs });
let view: ReturnType<typeof render>;
const show = async (data: object) => { page.data = data as never; if (view) view.rerender(<LeanTrade />); else view = render(<LeanTrade />); await act(async () => { await vi.advanceTimersByTimeAsync(0); }); };
const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const sheetOpen = () => !!screen.queryByTestId("ticket-sheet") && !screen.getByTestId("ticket-sheet").closest("[hidden]");
const openSheet = async () => { fireEvent.click(screen.getByTestId("phone-long")); await later(0); fireEvent.change(screen.getByTestId("seat-money"), { target: { value: "25" } }); await later(0); };
const typed = () => (screen.getByTestId("seat-money") as HTMLInputElement).value;

beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal("fetch", vi.fn(async () => new Response("{}"))); vi.stubGlobal("matchMedia", (q: string) => ({ matches: /max-width/.test(q), media: q, addEventListener() {}, removeEventListener() {} }));
  __forgetTypedForTest(); localStorage.clear(); h.got = []; view = undefined as never; page.wallet = me; h.path = `/trade/${A.toBase58()}`; window.history.replaceState(null, "", h.path);
  h.sent = 0; h.sides = []; h.adapter = {}; const trade = async (o: { buys: boolean }) => { h.sent++; h.sides.push(o.buys); return true; };
  h.off = seatDesk({ trade, view: undefined, mayTrade: false, knows: false, lane: { alive: 0, away: false, slot: null, prices: [], capUsd: null, minUsd: null } }); // what the real desk is without a market
  h.desk = seatDesk({ trade, lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U } });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); window.history.replaceState(null, "", "/"); });

it("the first list gets too old before the live one is here: the sheet stays open with its amount, the desk has no market, and the age is said", async () => {
  await show(saved(5_000)); await openSheet(); expect(sheetOpen()).toBe(true);
  await show(saved(MAX_TOTAL_AGE_MS + 1_000));
  expect(screen.queryByTestId("lean-look-market")).toBeNull(); expect(sheetOpen()).toBe(true); expect(typed()).toBe("25");
  expect(h.got.at(-1)).toBeNull(); expect(screen.getByTestId("lean-updating").textContent).toMatch(/Prices from 41/);
  const b = screen.getByTestId("seat-submit") as HTMLButtonElement; expect([b.textContent, b.disabled]).toEqual(["Reading your wallet", true]); fireEvent.click(b); await later(0); expect(h.sent).toBe(0);
  await show({ items: live }); expect(sheetOpen()).toBe(true); expect(typed()).toBe("25"); expect((h.got.at(-1) as MarketItem).address.equals(A)).toBe(true); expect(screen.queryByTestId("lean-updating")).toBeNull();
});
it("a wallet connects and for a moment there is no list at all: the sheet stays", async () => {
  await show({ items: live }); await openSheet(); await show({ items: undefined });
  expect(screen.queryByTestId("lean-trade-loading")).toBeNull(); expect(sheetOpen()).toBe(true); expect(h.got.at(-1)).toBeNull();
  await show({ items: live }); expect(sheetOpen()).toBe(true); expect(typed()).toBe("25");
});
it("what it stands with meanwhile says nothing about a wallet: a seat and a position read for the one before are gone", async () => {
  await show({ items: [market(A, "AAA", { position: { side: "long", notional: 5n * U } }), live[1]] }); expect(screen.getByTestId("lean-position-strip")).toBeTruthy(); h.got = []; await show({ items: undefined });
  expect(h.got.every((x) => x === null)).toBe(true); expect(screen.queryByTestId("lean-position-strip")).toBeNull();
});
it("not for ever: after twenty seconds without a live list it is the page to look at only, as before", async () => {
  await show(saved(5_000)); await openSheet(); await show(saved(MAX_TOTAL_AGE_MS + 1_000)); await later(HOLD - 1_000); expect(screen.queryByTestId("lean-look-market")).toBeNull();
  await later(1_100); expect(screen.getByTestId("lean-look-market")).toBeTruthy(); expect(h.got.at(-1)).toBeNull();
});
it("reads that fail are no pause: the page to look at only comes at once, as before", async () => {
  await show(saved(5_000)); await openSheet(); await show({ ...saved(6_000), failing: true }); expect(screen.getByTestId("lean-look-market")).toBeTruthy(); expect(h.got.at(-1)).toBeNull();
});
it("the page opens with a list that is a little too old: the sheet can be opened and filled in at once, nothing can be ordered, and the live list takes it over", async () => {
  await show(saved(MAX_TOTAL_AGE_MS + 1_000)); await openSheet(); expect(sheetOpen()).toBe(true); expect(screen.getByTestId("lean-updating")).toBeTruthy(); expect(h.got.every((x) => x === null)).toBe(true);
  fireEvent.click(screen.getByTestId("seat-submit")); await later(0); expect(h.sent).toBe(0); await show({ items: live }); expect(sheetOpen()).toBe(true); expect(typed()).toBe("25");
});
it("a list from longer ago, and another market, are not held", async () => {
  await show(saved(120_000)); expect(screen.getByTestId("lean-look-market")).toBeTruthy();
  await show({ items: live }); h.path = `/trade/${B.toBase58()}`; window.history.replaceState(null, "", h.path); await show({ items: undefined }); expect(screen.getByTestId("lean-trade-loading")).toBeTruthy();
});
it("one gap is held once: a read that fails and comes back in between, or after it, does not start the twenty seconds again", async () => {
  await show(saved(5_000)); await show(saved(MAX_TOTAL_AGE_MS + 1_000)); const gone = page.data as { earlyAt: number }; await later(15_000); await show({ ...gone, failing: true }); await show(gone); expect(screen.queryByTestId("lean-look-market")).toBeNull();
  await later(5_100); expect(screen.getByTestId("lean-look-market")).toBeTruthy(); await show({ ...gone, failing: true }); await show(gone); expect(screen.getByTestId("lean-look-market")).toBeTruthy();
});
it("the side chosen while it is held is the side of the order afterwards", async () => {
  await show({ items: live }); await openSheet(); await show({ items: undefined }); fireEvent.click(screen.getByTestId("seat-side-short")); await later(0); expect(screen.getByTestId("seat-side-short").getAttribute("aria-checked")).toBe("true");
  await show({ items: live }); expect(screen.getByTestId("seat-side-short").getAttribute("aria-checked")).toBe("true"); fireEvent.click(screen.getByTestId("seat-submit")); await later(0); expect(h.sides).toEqual([false]);
});
it("no saved list at all: the age of the price is still said, by the market's own read", async () => {
  await show({ items: [market(A, "AAA", { readAt: Date.now() - 7_000 }), live[1]] }); await show({ items: undefined }); expect(screen.getByTestId("lean-updating").textContent).toMatch(/Prices from 7/); await later(3_000); expect(screen.getByTestId("lean-updating").textContent).toMatch(/Prices from 10/);
});
it("the chain's code is late: a page that starts with an old list is one to look at until it is here, so that no sheet opens that would shut again", async () => {
  h.adapter = null; await show(saved(MAX_TOTAL_AGE_MS + 10_000)); expect(screen.getByTestId("lean-look-market")).toBeTruthy(); expect(screen.queryByTestId("phone-long")).toBeNull();
  await later(2_500); h.adapter = {}; await show({ ...page.data }); await openSheet(); expect(sheetOpen()).toBe(true); await show({ items: live }); expect(sheetOpen()).toBe(true); expect(typed()).toBe("25");
});
it.each([["has come to its end by its date", { lock: { end: 1n, now: 2n } }], ["has ended", { status: 1 }], ["is paused", { halted: true }], ["has a price that stands still", { oracle: { dtSlots: 9_000n, maxStalenessSlots: 1000n } }]])("a market that %s is not held, also when only the saved copy says so", async (_, o) => {
  const over = [market(A, "AAA", o), live[1]], closeLeft = vi.fn(), gone = { items: undefined, early: over, earlyAt: Date.now() - MAX_TOTAL_AGE_MS - 1_000, closeLeft };
  await show({ items: over, closeLeft }); await show(gone); expect(screen.getByTestId("lean-look-market")).toBeTruthy(); expect(screen.queryByTestId("lean-close-left")).toBeNull();
  await show({ items: live }); await show(gone); expect(screen.getByTestId("lean-look-market")).toBeTruthy();
});
it("a market that is still opening is not held: it is never called one that is not open", async () => {
  const o = openingItem(A, { label: "NEW", asset: "NEW", markPrice: P, creator: me, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n } });
  await show({ items: [o, live[1]] }); expect(screen.queryAllByTestId("lean-trade-opening").length).toBeGreaterThan(0); await show({ items: undefined, early: [o, live[1]], earlyAt: Date.now() - 45_000 }); expect(screen.queryByTestId("lean-ticket-blocked")).toBeNull(); expect(screen.queryByTestId("phone-long")).toBeNull();
});

const pos = { side: "long" as const, size: 5n * U, notional: 5n * P, pnl: 0n, closeSize: 5n * U, marketAddress: A.toBase58(), marketId: A.toBase58(), symbol: "AAA", maintenanceMargin: U };
const seatOf = () => ({ address: A, slot: 1000n, seat: { wallet: me, asked: false, askTime: 0n, askSlot: 0n, ownSlot: 0n, askQty: 0n, keys: [], portfolio: A }, account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: [pos] } });
const withPosition = async () => { h.desk = { ...(h.desk as object), view: seatOf() }; const d = { items: [market(A, "AAA", { position: { side: "long", notional: pos.notional }, seat: seatOf() }), live[1]] }; await show(d); fireEvent.click(screen.getByTestId("lean-phone-close")); await later(0); return d; };
const closeSheet = () => screen.queryByTestId("close-here")?.textContent ?? "";
it("an open close sheet never calls a position closed that is only not read: it says so, and the close is there again with the market", async () => {
  const d = await withPosition(); expect(screen.getByTestId("seat-close")).toBeTruthy(); await show({ items: undefined });
  expect(closeSheet()).toContain("being read again"); expect(closeSheet()).not.toContain("is closed"); expect(screen.queryByTestId("seat-close")).toBeNull(); await show(d); expect(screen.getByTestId("seat-close")).toBeTruthy();
});
it.each([["is locked", null], ["is another one", k()]])("the wallet %s: the close sheet of the one before goes", async (_, next) => {
  await withPosition(); page.wallet = next; await show({ items: undefined }); expect(screen.queryByTestId("seat-close")).toBeNull(); expect(closeSheet()).toBe(""); await show({ items: live }); expect(closeSheet()).toBe("");
});
it("a position that really is closed is still called closed", async () => { await withPosition(); h.desk = seatDesk({ lane: (h.desk as { lane: object }).lane }); await show({ items: live }); expect(closeSheet()).toContain("This position is closed."); });
it("held, nothing else of the market can be sent either: the updates in its info wait", async () => {
  const mine = [market(A, "AAA", { creator: me, lpAuth: me, relayCfg: k() }), live[1]], updateLimits = vi.fn(), look = () => screen.queryAllByTestId("lean-update-limits") as HTMLButtonElement[];
  await show({ items: mine, updateLimits }); const info = screen.queryByTestId("phone-tab-info") ?? screen.queryByText("Info"); if (info) { fireEvent.click(info); await later(0); } expect(look().every((b) => !b.disabled)).toBe(true);
  await show({ items: undefined, updateLimits }); for (const b of look()) { expect(b.disabled).toBe(true); fireEvent.click(b); } expect(updateLimits).not.toHaveBeenCalled(); expect(look().length).toBeGreaterThan(0);
});
