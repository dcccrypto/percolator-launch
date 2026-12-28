// @vitest-environment happy-dom
/**
 * The real trade page with the real <head> script: Long or Short pressed on the first picture belongs to the address it was pressed at. The picture also stands for a market that is still looked for,
 * so without that the press waited for the next market and turned round what had been typed for a Long (money review of 28 Dec, B1 and C1).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { RX_DEPOSIT, tradingStateOf } from "@/lib/engine/addons/views/enable";
import { limitsView } from "@/lib/engine/addons/views/limits";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "../engine/addons/limits-fixture";
import { page, seatDesk } from "../engine/helpers/trade-page";

const h = vi.hoisted(() => ({ path: "/trade", desk: null as unknown, /** markets of the list could not be read */ short: false }));
vi.mock("@/components/lean/app/LeanAppProvider", async () => (await import("../engine/helpers/trade-page")).provider());
vi.mock("@/hooks/useWalletCompat", async () => (await import("../engine/helpers/trade-page")).walletCompat());
vi.mock("@/components/lean/app/trade/LeanChart", async () => (await import("../engine/helpers/trade-page")).chart());
vi.mock("@/hooks/lean/useIndexStats", async (o) => (await import("../engine/helpers/trade-page")).indexStats(o as never));
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => h.path }));
vi.mock("@/hooks/useTokenChart", () => ({ useTokenChart: () => ({ candles: [] }) }));
vi.mock("@/hooks/lean/useEntryPrices", () => ({ useEntryPrices: () => () => null }));
vi.mock("@/hooks/lean/useLeanIndexer", async (o) => ({ ...(await o<object>()), useIndexerEvents: () => ({ rows: [], error: null, enabled: true }), useIndexerTrades: () => ({ rows: [], error: null, enabled: true }) }));
vi.mock("@/hooks/lean/addons/useSeat", async (o) => ({ ...(await o<object>()), useSeat: () => h.desk }));
vi.mock("@/lib/engine/addons/views/read", async (o) => { const real = await o<typeof import("@/lib/engine/addons/views/read")>(); return { ...real, listIncomplete: (items: never) => h.short || real.listIncomplete(items) }; });
import LeanTrade from "@/components/lean/app/pages/LeanTrade";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { bootScript } from "@/lib/engine/snapshot";
import { dropEarlySide, takeEarlyOpen } from "@/lib/engine/early-paint";

const U = 1_000_000n, P = fixtureLimits.market.markPrice, k = () => Keypair.generate().publicKey, me = k(), A = k(), B = k(), C = k();
const market = (address: typeof A, asset: string, o: object = {}) => ({ address, label: asset, asset, displaySymbol: asset, markPrice: P, bySeat: true, limitsInput: fixtureLimits, limits: limitsView(fixtureLimits), margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, riskCfg: k(), relayCfg: null, position: null, status: 0,
  funding: { kind: "none", rule: "" }, trading: tradingStateOf({ cfg: { rxLong: me, rxShort: me, lpAuth: me }, lpEquity: 1000n * U, rx: { long: RX_DEPOSIT, short: RX_DEPOSIT } } as never), nowSlot: 1000n, oracle: { dtSlots: 1n, maxStalenessSlots: 1000n }, ...o }) as unknown as MarketItem;
let sent: { buys: boolean }[], view: ReturnType<typeof render>;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
const to = async (m: typeof A) => { h.path = `/trade/${m.toBase58()}`; window.history.pushState(null, "", h.path); if (view) view.rerender(<LeanTrade />); else view = render(<LeanTrade />); await settle(); };
/** the frame's own button, or, where the page has no frame at this moment, one that the <head> script hears just the same */
const early = (side: string) => { let b = document.querySelector<HTMLElement>(`[data-early-side="${side}"]`), own: HTMLElement | null = null; if (!b) { own = b = document.createElement("button"); b.setAttribute("data-early-side", side); document.body.append(b); } b.click(); own?.remove(); };
const button = () => screen.getByTestId("seat-submit") as HTMLButtonElement, long25 = () => { fireEvent.click(screen.getByTestId("seat-side-long")); fireEvent.change(screen.getByTestId("seat-money"), { target: { value: "25" } }); };
const press = async () => { fireEvent.click(button()); await settle(); return sent.map((w) => w.buys); };

beforeEach(async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("{}"))); __forgetTypedForTest(); localStorage.clear(); h.short = false; document.documentElement.removeAttribute("data-held"); sent = []; view = undefined as never;
  h.desk = seatDesk({ lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U }, trade: async (w: { buys: boolean }) => { sent.push(w); return true; } });
  page.wallet = me; page.data = { items: [market(A, "AAA"), market(B, "BBB")] }; window.history.replaceState(null, "", `/trade/${A.toBase58()}`); new Function(bootScript(undefined))();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); delete (window as unknown as Record<string, unknown>).__LEAN_BOOT__; window.history.replaceState(null, "", "/"); });

describe("Long 25 was typed in A", () => {
  it("goes on to B as a Long, and that is what a press sends", async () => { await to(A); long25(); expect(button().textContent).toMatch(/^Long AAA/); await to(B); expect(button().textContent).toMatch(/^Long BBB/); expect(await press()).toEqual([true]); });
  it.each([["on to B", B, "BBB"], ["back to A", A, "AAA"]] as const)("Short is pressed on the picture of C, which is on no list, and %s: still Long 25", async (_n, next, name) => {
    await to(A); long25(); await to(C); expect(screen.queryByTestId("seat-submit")).toBeNull(); early("short"); await to(next);
    expect(button().textContent).toMatch(new RegExp(`^Long ${name}`)); expect((screen.getByTestId("seat-money") as HTMLInputElement).value).toBe("25"); expect(await press()).toEqual([true]);
  });
  it("Short had been pressed on A's own picture, with A known already: the Long is the later word, in A and in B", async () => {
    await to(A); early("short"); await to(A); expect(screen.getByTestId("seat-side-short").getAttribute("aria-checked") ?? screen.getByTestId("seat-side-short").getAttribute("aria-pressed")).toBe("true"); long25(); await to(B); expect(button().textContent).toMatch(/^Long BBB/); expect(await press()).toEqual([true]);
  });
});
it("Short pressed on the picture of A alone is Short in A", async () => { early("short"); await to(A); fireEvent.change(screen.getByTestId("seat-money"), { target: { value: "25" } }); expect(button().textContent).toMatch(/^Short AAA/); expect(await press()).toEqual([false]); });
it("Short pressed on the picture of A, and straight on to B before the page draws: B is Long and empty", async () => { await to(A); early("short"); await to(B); fireEvent.change(screen.getByTestId("seat-money"), { target: { value: "25" } }); expect(button().textContent).toMatch(/^Long BBB/); });
it("the page keeps the mark of a held position for the next load, takes it away only when the whole list says there is none", async () => {
  const marked = () => document.documentElement.hasAttribute("data-held"), list = async (...items: MarketItem[]) => { page.data = { items }; await to(A); };
  await list(market(A, "AAA"), market(B, "BBB", { position: { side: "long", size: U, notional: P, pnl: 0n } })); expect(marked()).toBe(true);
  await list(market(A, "AAA"), market(B, "BBB", { walletUnknown: true })); expect(marked()).toBe(true);
  h.short = true; await list(market(A, "AAA")); expect(marked()).toBe(true); h.short = false; // B, where it is held, is one that could not be read
  await list(market(A, "AAA"), market(B, "BBB")); expect(marked()).toBe(false);
});

it("/trade without an address: Short pressed on a picture that names AAA, and the page opens on B, where 25 was typed for a Long: Long 25", async () => {
  await to(B); long25(); cleanup(); view = undefined as never; page.data = { items: undefined as never }; h.path = "/trade"; window.history.pushState(null, "", "/trade"); view = render(<LeanTrade />); await settle();
  early("short"); page.data = { items: [market(A, "AAA"), market(B, "BBB")] }; view.rerender(<LeanTrade />); await settle();
  expect(button().textContent).toMatch(/^Long BBB/); expect(await press()).toEqual([true]);
});
it("/trade without an address and nothing typed before: the press on the picture counts", async () => {
  page.data = { items: undefined as never }; h.path = "/trade"; window.history.pushState(null, "", "/trade"); view = render(<LeanTrade />); await settle(); early("short");
  page.data = { items: [market(A, "AAA"), market(B, "BBB")] }; view.rerender(<LeanTrade />); await settle(); fireEvent.change(screen.getByTestId("seat-money"), { target: { value: "25" } }); expect(button().textContent).toMatch(/^Short /);
});
it("a press that was made at another address takes its order sheet and its light along when it goes; one made here opens the sheet once", () => {
  const light = document.createElement("button"); light.setAttribute("data-early-side", "short"); document.body.append(light); const here = window.location.pathname;
  light.click(); expect(light.getAttribute("aria-pressed")).toBe("true"); dropEarlySide("/trade/other"); expect(light.getAttribute("aria-pressed")).toBe("false"); expect(takeEarlyOpen()).toBe(false);
  light.click(); window.history.pushState(null, "", "/trade/other"); expect(takeEarlyOpen()).toBe(false); window.history.pushState(null, "", here);
  light.click(); dropEarlySide(here); dropEarlySide(); expect(takeEarlyOpen()).toBe(true); expect(takeEarlyOpen()).toBe(false); light.remove();
});
