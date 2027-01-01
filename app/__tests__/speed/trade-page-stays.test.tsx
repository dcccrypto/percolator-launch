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

const h = vi.hoisted(() => ({ path: "/trade", desk: null as unknown, off: null as unknown, sent: 0, got: [] as unknown[] }));
vi.mock("@/components/lean/app/LeanAppProvider", async () => (await import("../engine/helpers/trade-page")).provider());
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
  h.sent = 0; const trade = async () => { h.sent++; return true; };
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
