// @vitest-environment happy-dom
/** Nothing that appears or goes by itself moves a button: the trade page in every state of a close and of an order, laid out in a real browser with the app's own CSS (places.mjs), and the places of the buttons compared */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair } from "@solana/web3.js";
import { RX_DEPOSIT, tradingStateOf } from "@/lib/engine/addons/views/enable";
import { limitsView } from "@/lib/engine/addons/views/limits";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "../engine/addons/limits-fixture";
import { page, seatDesk } from "../engine/helpers/trade-page";

const h = vi.hoisted(() => ({ desk: null as unknown, path: "/trade", acc: {} as object, faucet: {} as object, media: "" }));
vi.mock("@/components/lean/app/LeanAppProvider", async () => { const p = (await import("../engine/helpers/trade-page")).provider(); return { ...p, useLeanAccount: () => ({ ...p.useLeanAccount(), actions: { busy: null }, ...h.acc }), useLeanAppFaucet: () => ({ ...p.useLeanAppFaucet(), ...h.faucet }) }; });
vi.mock("@/hooks/useWalletCompat", async () => (await import("../engine/helpers/trade-page")).walletCompat());
vi.mock("@/components/lean/app/trade/LeanChart", async () => (await import("../engine/helpers/trade-page")).chart());
vi.mock("@/hooks/lean/useIndexStats", async (o) => (await import("../engine/helpers/trade-page")).indexStats(o as never));
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => h.path }));
vi.mock("@/hooks/useTokenChart", () => ({ useTokenChart: () => ({ candles: [] }) }));
vi.mock("@/hooks/lean/useEntryPrices", () => ({ useEntryPrices: () => () => null }));
vi.mock("@/hooks/lean/useLeanIndexer", async (o) => ({ ...(await o<object>()), useIndexerEvents: () => ({ rows: [], error: null, enabled: true }), useIndexerTrades: () => ({ rows: [], error: null, enabled: true }) }));
vi.mock("@/hooks/lean/addons/useSeat", async (o) => ({ ...(await o<object>()), useSeat: () => h.desk }));
import LeanTrade from "@/components/lean/app/pages/LeanTrade";
import { __forgetEntriesForTest, put } from "@/lib/engine/addons/seat/entry";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";

const U = 1_000_000n, P = fixtureLimits.market.markPrice, k = () => Keypair.generate().publicKey, me = k(), A = k(), seatAt = k();
const market = (o: object = {}) => ({ address: A, label: "AAA", asset: "AAA", displaySymbol: "AAA", markPrice: P, bySeat: true, limitsInput: fixtureLimits, limits: limitsView(fixtureLimits), margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, riskCfg: k(), relayCfg: null, position: null, status: 0,
  funding: { kind: "none", rule: "" }, trading: tradingStateOf({ cfg: { rxLong: me, rxShort: me, lpAuth: me }, lpEquity: 1000n * U, rx: { long: RX_DEPOSIT, short: RX_DEPOSIT } } as never), nowSlot: 1000n, oracle: { dtSlots: 1n, maxStalenessSlots: 1000n }, ...o }) as unknown as MarketItem;
const lane = (o: object = {}, px = P) => ({ alive: 3, away: false, slot: 1000n, prices: [px, px, px], capUsd: 10_000n * U, minUsd: 5n * U, ...o });
const view = (size: bigint, seat: object = {}, account: object = {}) => ({ address: seatAt, slot: 1000n, at: Date.now(), seat: { asked: false, forced: false, askTime: 0n, askSlot: 0n, ownSlot: 0n, askQty: 0n, seq: 1n, keys: [], portfolio: seatAt, ...seat }, account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: size ? [{ side: "long", size, notional: (size * P) / U, pnl: 0n }] : [], ...account } });
const asked = (age: bigint, o: object = {}) => ({ asked: true, askSlot: 1000n - age, ownSlot: 1000n - age, askQty: 1n << 63n, ...o });
const q = (id: string) => screen.queryByTestId(id) as HTMLInputElement & HTMLButtonElement;
let drawn: ReturnType<typeof render>, now = 5_000_000, seen: Record<string, string>;
/** the page as it is now, under a name */
const look = (name: string) => { seen[name] = document.body.innerHTML; };
/** the same page, with something of it changed that nobody pressed for */
const by = async (name: string, o: { desk?: object; item?: object; acc?: object; faucet?: object; /** its entry price is known */ entry?: true }) => { if (o.entry) put(seatAt.toBase58(), { seq: 1n, held: U, cost: U * P }); else __forgetEntriesForTest(); h.desk = seatDesk({ lane: lane(), view: view(0n), ...o.desk }); h.acc = o.acc ?? {}; h.faucet = o.faucet ?? {}; page.data = { items: [market(o.item)] }; now += 5_000; await act(async () => { drawn.rerender(<LeanTrade />); await new Promise((r) => setTimeout(r, 0)); }); look(name); };
/** what a screen of this width says to a question of the page's */
const says = (x: string, width: number) => { const px = (m: RegExp) => { const f = m.exec(x); return f ? Number(f[1]) * (f[2] === "px" ? 1 : 16) : null; }, least = px(/min-width: ?([\d.]+)(px|r?em)/), most = px(/max-width: ?([\d.]+)(px|r?em)/); return least === null && most === null ? /pointer: ?coarse/.test(x) && width < 1440 : (least === null || width >= least) && (most === null || width <= most); };
const start = async (width: number, o: Parameters<typeof by>[1]) => { vi.stubGlobal("matchMedia", (x: string) => ({ matches: says(x, width), media: x, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} })); drawn = render(<LeanTrade />); await by("start", o); };
/** a phone and a tablet are touched */
const HIGH: Record<number, number> = { 390: 844, 430: 932, 820: 1180, 1440: 900 }, places = (width: number): Record<string, Record<string, number[]>> => { const dir = mkdtempSync(join(tmpdir(), "places-")); try { writeFileSync(join(dir, "in.json"), JSON.stringify({ width, height: HIGH[width], touch: width < 1440, pictures: seen })); return JSON.parse(execFileSync(process.execPath, [join(process.cwd(), "__tests__/ux-system/places.mjs"), dir], { encoding: "utf8", maxBuffer: 1 << 28 })); } finally { if (!process.env.PLACES_LOG) rmSync(dir, { recursive: true, force: true }); } };

beforeEach(() => { vi.stubGlobal("fetch", vi.fn(async () => new Response("{}"))); vi.spyOn(performance, "now").mockImplementation(() => now); __forgetTypedForTest(); localStorage.clear(); seen = {}; page.wallet = me; h.path = `/trade/${A.toBase58()}`; window.history.replaceState(null, "", h.path); h.desk = seatDesk({ lane: lane(), view: view(0n) }); h.acc = {}; h.faucet = {}; page.data = { items: [market()] }; });
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); window.history.replaceState(null, "", "/"); });

const held = view(U), keys = [1, 2, 3, 4].map((place) => ({ key: k(), until: 1n << 60n, end: 1n << 60n, place }));
/** all that can become of a close while its sheet is open */
const CLOSE: Record<string, Parameters<typeof by>[1]> = {
  calm: { desk: { view: held } }, "the price falls": { desk: { view: held, lane: lane({}, (P * 97n) / 100n) } }, "the pool is far off": { desk: { view: held, lane: lane({}, P / 2n) } }, "and that is asked about": { desk: { view: held, lane: lane({}, P / 2n), far: { share: 100 } } },
  "it did not fill": { desk: { view: held, stuck: true } }, "no live price": { desk: { view: held, lane: lane({ prices: [] }) } }, "the servers are away": { desk: { view: held, byWallet: true, lane: lane({ away: true, alive: 0, prices: [] }) } }, "one read finds nothing": { desk: { view: null } }, "a small vault": { desk: { view: held }, item: { limitsInput: { ...fixtureLimits, lpEquity: fixtureLimits.lpEquity / 200n } } },
  "it is going out": { desk: { view: held, busy: "close" } }, "a part is too small": { desk: { view: held, lane: lane({ minUsd: 600n * U }) } }, "asked": { desk: { view: view(U, asked(5n)) } }, "asked for long": { desk: { view: view(U, asked(80n)) } }, "the ask ran out": { desk: { view: view(U, asked(200n)) } }, "the pool closes a part": { desk: { view: view(U, asked(5n, { forced: true, askQty: 0n })) } },
  "the pool is slow": { desk: { view: view(U, asked(60n, { forced: true, askQty: 0n })) } }, "the market has ended": { desk: { view: held }, item: { status: 2, coreState: { ...fixtureLimits.market, maxOi: 60_000_000n, oiLong: U, oiShort: U, rawBasisLong: U, rawBasisShort: U, status: 2 } } }, "what it cost is known": { desk: { view: held }, entry: true }, "money to come later": { desk: { view: held, comes: () => ({ out: 50n * U, owed: 9n * U }) } },
};
/** the longest figures there can be: more than a million dollars, a long name and a small price */
const M = 1_000_000n, tiny = 123_400n, much = { ...fixtureLimits, lpEquity: 100_000n * M * U, cfg: { ...fixtureLimits.cfg, thr: [1n, 2n, 3n], nFloorAtoms: 0n, utilMaxBps: 10_000n }, market: { ...fixtureLimits.market, markPrice: tiny } }, LONG = { asset: "WWWWWWWWWW", displaySymbol: "WWWWWWWWWW", label: "WWWWWWWWWW", markPrice: tiny, limitsInput: much, limits: limitsView(much as never) };
const wide = (size: bigint, o: object = {}, cap = 100_000n * M * U): Parameters<typeof by>[1] => ({ desk: { view: view(size, {}, { equity: 0n, capital: 0n, positions: size ? [{ side: "long", size, notional: 1_234_567_890_000n, pnl: 0n }] : [], ...o }), lane: lane({ capUsd: cap }, tiny) }, item: LONG, acc: { tokenBalance: 9_876_543_210_000n } });
/** and of an order that is typed and not pressed yet */
const flat = view(0n, {}, { equity: 0n, capital: 0n }), ORDER: Record<string, Parameters<typeof by>[1]> = {
  calm: { desk: { view: flat } }, "the price falls": { desk: { view: flat, lane: lane({}, (P * 97n) / 100n) } }, "a first order": { desk: { view: null } }, "a fifth browser": { desk: { view: view(0n, { keys }, { equity: 0n, capital: 0n }), mayTrade: false, myKey: k() } }, "the wallet is empty": { desk: { view: flat }, acc: { tokenBalance: 0n }, faucet: { enabled: true, checked: true } },
  "the wallet has less": { desk: { view: flat }, acc: { tokenBalance: 50n * U } }, "the wallet is not read": { desk: { view: flat }, acc: { tokenBalance: null } }, "money lies here": { desk: { view: view(0n) } }, "the servers are away": { desk: { view: flat, lane: lane({ away: true, alive: 0, prices: [] }) } }, "no live price": { desk: { view: flat, lane: lane({ prices: [] }) } },
  "the side is full": { desk: { view: flat, lane: lane({ capUsd: 0n }) } }, "little room": { desk: { view: flat, lane: lane({ capUsd: 40n * U }) } }, "a small vault": { desk: { view: flat }, item: { limitsInput: { ...fixtureLimits, lpEquity: fixtureLimits.lpEquity / 20n } } }, "a position is there": { desk: { view: held } }, "its close did not fill": { desk: { view: view(U, asked(200n)) } }, "no leverage": { desk: { view: flat }, item: { limitsInput: { ...fixtureLimits, cfg: { ...fixtureLimits.cfg, ceilX100: 100n, lLaunch: 100n } } } }, "no room at all": { desk: { view: flat }, item: { coreState: { ...fixtureLimits.market, maxOi: 0n, oiLong: 0n, oiShort: 0n, status: 0 } } }, "it is not known what is here": { desk: { view: undefined } }, "money is moving": { desk: { view: flat, busy: "deposit" } },
};
describe.each([["on a wide screen", [1440]], ["on a tablet", [820]], ["on a phone", [390, 430]]] as const)("%s", (_, widths) => {
  const phone = widths[0] === 390;
  it("the close: three shares, one button, two small ones, each in its one place whatever is said below", async () => {
    await start(widths[0], CLOSE.calm!); fireEvent.click(q("seat-open-close")); expect(q("close-here").hidden).toBe(false); seen = {};
    for (const [name, o] of Object.entries(CLOSE)) { await by(name, o); if (name !== "one read finds nothing") expect(screen.getAllByTestId("seat-open"), name).toHaveLength(1); }
    for (const width of widths) { const at = places(width), all = Object.entries(at).map(([name, b]) => [name, Object.fromEntries(Object.entries(b).filter(([id]) => ["seat-close", "seat-close-25", "seat-close-50", "seat-close-100", "seat-far-yes", "seat-far-no", "seat-ask-close", "seat-ask-again", "seat-ask-all", "seat-settle", "seat-end", "seat-drop", "seat-clear"].includes(id)))] as const);
    if (process.env.PLACES_LOG) writeFileSync(`${process.env.PLACES_LOG}-close-${width}.json`, JSON.stringify(Object.fromEntries(all), null, 1));
    const spots = new Map<string, string[]>(); for (const [name, b] of all) for (const [id, r] of Object.entries(b)) spots.set(String(r), [...(spots.get(String(r)) ?? []), `${id}: ${name}`]);
    expect(all.filter(([, b]) => Object.keys(b).length > 1).length).toBeGreaterThan(12); expect(spots.size, JSON.stringify([...spots], null, 1)).toBeLessThanOrEqual(6); }
  }, 120_000);
  it("there is one close box, and it stays: half is chosen, the sheet is shut or a read finds nothing, much happens, and it is half", async () => {
    await start(widths[0], CLOSE.calm!); const boxes = () => document.querySelectorAll("[data-testid=seat-open]").length; fireEvent.click(q("seat-open-close")); fireEvent.click(q("seat-close-50")); expect(q("seat-close").textContent).toBe("Close 50%, $50.00");
    for (const [name, o] of Object.entries(CLOSE)) { for (const shut of [true, false]) { if (shut) fireEvent.click(screen.getByTestId("close-here-scrim")); await by(name, o); expect(boxes(), name).toBe(name === "one read finds nothing" ? 0 : 1); } fireEvent.click(q("seat-open-close") ?? document.body); await by("back", CLOSE.calm!); fireEvent.click(q("seat-open-close")); expect([q("close-here").hidden, q("seat-close").textContent], name).toEqual([false, "Close 50%, $50.00"]); }
    await by("closed", { desk: { view: flat } }); await by("a new position", CLOSE.calm!); expect(q("seat-close").textContent).toBe("Close all $100.00");
  }, 60_000);
  it.each([["an order", true], ["an order that closes", false]] as const)("%s: the sides, the shares and the button that sends it", async (_, buys) => {
    const first = buys ? ORDER.calm! : { desk: { view: held } }, all = buys ? ORDER : { ...CLOSE, "it is closed elsewhere": { desk: { view: flat } } };
    await start(widths[0], first); if (phone) fireEvent.click(q(buys ? "phone-long" : "phone-short")); else if (!buys) fireEvent.click(q("seat-side-short")); fireEvent.change(q(buys ? "seat-money" : "seat-size-input"), { target: { value: "100" } }); seen = {}; for (const [name, o] of Object.entries(all)) { await by(name, o); expect(q("seat-submit"), name).toBeTruthy(); if (name === "no leverage") expect(q("seat-lever")).toBeNull(); }
    for (const width of widths) { const at = places(width), moved: string[] = []; if (process.env.PLACES_LOG) writeFileSync(`${process.env.PLACES_LOG}-order-${buys ? "opens" : "closes"}-${width}.json`, JSON.stringify(at));
    for (const id of ["seat-side-long", "seat-side-short", ...["25", "50", "75", "100"].map((x) => `seat-${buys ? "money-pct" : "share"}-${x}`), "seat-submit"]) { expect(at.calm![id], id).toBeTruthy(); for (const [name, b] of Object.entries(at)) if (b[id] && String(b[id]!.slice(0, 2)) !== String(at.calm![id]!.slice(0, 2))) moved.push(`${id}: ${at.calm![id]} -> ${b[id]}, ${name}`); }
    expect(moved, `${width}`).toEqual([]); }
  }, 120_000);
  it("the longest figures there can be wrap nothing and lie over nothing: the button stands where it stands for $100, where no word is cut", async () => {
    await start(widths[0], ORDER.calm!); if (phone) fireEvent.click(q("phone-long")); const type = (v: string) => fireEvent.change(q("seat-money"), { target: { value: v } }); type("100"); seen = {}; look("calm");
    type("512345.67"); await by("much", wide(0n)); for (const at of ["1", "1.5", "2"]) { fireEvent.change(q("seat-lever"), { target: { value: at } }); look(`much, at ${at}`); }
    expect(q("seat-size").textContent).toMatch(/^\$1,\d{3},\d{3}\.\d\d$/); fireEvent.click(q("seat-lever-why-button")); look("and the reason is read"); expect(q("seat-lever-why")).toBeTruthy(); await by("much, and not much room", wide(0n, {}, 812_345n * U)); expect(q("seat-lever-why-button").textContent).toMatch(/room for \$\d{3},\d{3} why/); await by("much on top of much", wide(1_000_000_000_000n)); await by("and much lies here", wide(0n, { equity: 2n * M * U, capital: 2n * M * U })); type("99999999999"); look("more than there is"); type("1,5"); look("no amount");
    for (const width of widths) { const at = places(width); if (process.env.PLACES_LOG) writeFileSync(`${process.env.PLACES_LOG}-figures-${width}.json`, JSON.stringify(at)); expect(at.calm!["seat-submit"]).toBeTruthy(); expect(at.calm!["#cut"]).toEqual([]); for (const [name, b] of Object.entries(at)) { expect(b["#over"], `${width}: ${name}`).toEqual([]); /* its words may take a second line, downwards */ expect(b["seat-submit"]!.slice(0, 3), `${width}: ${name}`).toEqual(at.calm!["seat-submit"]!.slice(0, 3)); } }
  }, 120_000);
});
