// @vitest-environment happy-dom
/** The real trade page with the real <head> script: Long or Short pressed on the first picture belongs to the address it was pressed at (money reviews of 28 Dec, C1, N1, N3; ux2-speed) */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { RX_DEPOSIT, tradingStateOf } from "@/lib/engine/addons/views/enable";
import { limitsView } from "@/lib/engine/addons/views/limits";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "../engine/addons/limits-fixture";
import { page, seatDesk } from "../engine/helpers/trade-page";

const h = vi.hoisted(() => ({ path: "/trade", desk: null as unknown }));
vi.mock("@/components/lean/app/LeanAppProvider", async () => (await import("../engine/helpers/trade-page")).provider());
vi.mock("@/hooks/useWalletCompat", async () => (await import("../engine/helpers/trade-page")).walletCompat());
vi.mock("@/components/lean/app/trade/LeanChart", async () => (await import("../engine/helpers/trade-page")).chart());
vi.mock("@/hooks/lean/useIndexStats", async (o) => (await import("../engine/helpers/trade-page")).indexStats(o as never));
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => h.path }));
vi.mock("@/hooks/useTokenChart", () => ({ useTokenChart: () => ({ candles: [] }) }));
vi.mock("@/hooks/lean/useEntryPrices", () => ({ useEntryPrices: () => () => null }));
vi.mock("@/hooks/lean/useLeanIndexer", async (o) => ({ ...(await o<object>()), useIndexerEvents: () => ({ rows: [], error: null, enabled: true }), useIndexerTrades: () => ({ rows: [], error: null, enabled: true }) }));
vi.mock("@/hooks/lean/addons/useSeat", async (o) => ({ ...(await o<object>()), useSeat: () => h.desk }));
import LeanTrade from "@/components/lean/app/pages/LeanTrade";
import { CALM_MS } from "@/components/lean/addons/seat-ticket/aim";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { bootScript } from "@/lib/engine/snapshot";
import { dropEarlySide, earlySide, takeEarlyOpen } from "@/lib/engine/early-paint";

const U = 1_000_000n, P = fixtureLimits.market.markPrice, k = () => Keypair.generate().publicKey, me = k(), A = k(), B = k(), C = k();
const market = (address: typeof A, asset: string, o: object = {}) => ({ address, label: asset, asset, displaySymbol: asset, markPrice: P, bySeat: true, limitsInput: fixtureLimits, limits: limitsView(fixtureLimits), margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, riskCfg: k(), relayCfg: null, position: null, status: 0,
  funding: { kind: "none", rule: "" }, trading: tradingStateOf({ cfg: { rxLong: me, rxShort: me, lpAuth: me }, lpEquity: 1000n * U, rx: { long: RX_DEPOSIT, short: RX_DEPOSIT } } as never), nowSlot: 1000n, oracle: { dtSlots: 1n, maxStalenessSlots: 1000n }, ...o }) as unknown as MarketItem;
let sent: { buys: boolean }[], view: ReturnType<typeof render>;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const to = async (m: typeof A) => { h.path = `/trade/${m.toBase58()}`; window.history.pushState(null, "", h.path); if (view) view.rerender(<LeanTrade />); else view = render(<LeanTrade />); await settle(); };
/** the frame's own button, or, where the page has no frame at this moment, one that the <head> script hears just the same */
const early = (side: string) => { let b = document.querySelector<HTMLElement>(`[data-early-side="${side}"]`), own: HTMLElement | null = null; if (!b) { own = b = document.createElement("button"); b.setAttribute("data-early-side", side); document.body.append(b); } b.click(); own?.remove(); };
const button = () => screen.getByTestId("seat-submit") as HTMLButtonElement, long25 = () => { fireEvent.click(screen.getByTestId("seat-side-long")); fireEvent.change(screen.getByTestId("seat-money"), { target: { value: "25" } }); };
/** a box that is there with its page takes no press for a moment */
const press = async () => { await act(async () => { await new Promise((r) => setTimeout(r, CALM_MS)); }); fireEvent.click(button()); await settle(); return sent.map((w) => w.buys); };

beforeEach(async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}"))); __forgetTypedForTest(); localStorage.clear(); document.documentElement.removeAttribute("data-held"); sent = []; view = undefined as never;
  h.desk = seatDesk({ lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U }, trade: async (w: { buys: boolean }) => { sent.push(w); return true; } });
  page.wallet = me; page.data = { items: [market(A, "AAA"), market(B, "BBB")] }; window.history.replaceState(null, "", `/trade/${A.toBase58()}`); new Function(bootScript(undefined))();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); delete (window as unknown as Record<string, unknown>).__LEAN_BOOT__; window.history.replaceState(null, "", "/"); });

const at = async (path: string) => { h.path = path; window.history.pushState(null, "", path); if (view) view.rerender(<LeanTrade />); else view = render(<LeanTrade />); await settle(); };
const money = () => (screen.getByTestId("seat-money") as HTMLInputElement).value;

it("Long 25 typed in A, Short pressed on the picture of C, which is on no list, and back to A: still Long 25, and that is what a press sends", async () => {
  await to(A); long25(); await to(C); expect(screen.queryByTestId("seat-submit")).toBeNull(); early("short"); await to(A);
  expect(button().textContent).toMatch(/^Buy .*AAA/); expect(money()).toBe("25"); expect(await press()).toEqual([true]);
});
it("Short pressed on the picture of A alone is Short in A", async () => {
  early("short"); await to(A); fireEvent.change(screen.getByTestId("seat-money"), { target: { value: "25" } }); expect(button().textContent).toMatch(/^Short .*AAA/); expect(await press()).toEqual([false]);
});
it("Long 25 typed in B, the page left and opened at /trade while the list is not there: Short on that picture, which can name another market, does not turn B round", async () => {
  await to(B); long25(); view.unmount(); view = undefined as never; const all = page.data; page.data = { items: null } as never;
  await at("/trade"); early("short"); page.data = all; await at("/trade");
  expect(button().textContent).toMatch(/^Buy .*BBB/); expect(money()).toBe("25"); expect(await press()).toEqual([true]);
});
it("at /trade with nothing typed the press counts", async () => {
  const all = page.data; page.data = { items: null } as never; await at("/trade"); early("short"); page.data = all; await at("/trade");
  fireEvent.change(screen.getByTestId("seat-money"), { target: { value: "25" } }); expect(button().textContent).toMatch(/^Short /); expect(await press()).toEqual([false]);
});
it("a phone's order sheet opens once, at the address of the press, and not when its side was dropped", () => {
  const here = window.location.pathname;
  early("short"); expect(takeEarlyOpen()).toBe(true); expect(takeEarlyOpen()).toBe(false);
  early("short"); window.history.pushState(null, "", "/trade/other"); expect(takeEarlyOpen()).toBe(false);
  window.history.pushState(null, "", here); early("short"); dropEarlySide("/trade/other"); expect(earlySide(here)).toBeUndefined(); expect(takeEarlyOpen()).toBe(false);
  early("short"); dropEarlySide(here); expect(earlySide(here)).toBe("short"); expect(takeEarlyOpen()).toBe(true);
});
