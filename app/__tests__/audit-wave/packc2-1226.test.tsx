// @vitest-environment happy-dom
/** Pack C 2 (rw-final-appc-1226-r2, FAIL 7.4): each finding with the reviewer's repro as a row. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";

const h = vi.hoisted(() => ({
  wallet: {} as object, chain: null as object | null, mode: "unclear", sends: [] as { amount: bigint; filled?: boolean }[], real: false,
  fees: null as Map<string, unknown> | null, record: null as object | null, market: null as object | null, seatNow: null as ((v: unknown) => object) | null, items: [] as unknown[],
}));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => h.wallet, useConnectionCompat: () => ({ connection: null }) }));
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/my-markets" }));
vi.mock("@/lib/engine/addons/views/enable", async (o) => ({ ...(await o<object>()), readEnableChain: async () => h.chain, planProvide: async () => ({ label: "add", instructions: [], signers: [] }) }));
vi.mock("@/lib/engine/addons/launcher/earnings", async (o) => { const real = await o<typeof import("@/lib/engine/addons/launcher/earnings")>(); return { ...real, readEarnings: async (...a: Parameters<typeof real.readEarnings>) => h.fees ?? real.readEarnings(...a) }; });
vi.mock("@/lib/engine/addons/launcher/reinvest", async (o) => {
  const real = await o<typeof import("@/lib/engine/addons/launcher/reinvest")>();
  return { ...real, addFeesFlow: async (...a: Parameters<typeof real.addFeesFlow>) => {
    if (h.real) return real.addFeesFlow(...a);
    h.sends.push({ amount: a[1].amount, filled: a[1].filled });
    if (h.mode === "unclear") throw new Error("Confirmation timeout (90s) — tx may still land. Check explorer: abc");
    if (h.mode === "declined") throw new Error("User rejected the request.");
    return { signature: "s", amount: a[1].amount };
  } };
});
vi.mock("@percolator/lean", async (o) => {
  const real = await o<typeof import("@percolator/lean")>(), L = real.companions.launcher;
  return { ...real, parseMarket: (b: Buffer) => (h.market ?? real.parseMarket(b)), companions: { ...real.companions, launcher: { ...L, parseMarketRecord: (b: Buffer) => h.record ?? L.parseMarketRecord(b) } } };
});
vi.mock("@/lib/engine/addons/seat/orders", async (o) => { const real = await o<typeof import("@/lib/engine/addons/seat/orders")>(); return { ...real, mayTrade: (...a: Parameters<typeof real.mayTrade>) => !!h.seatNow || real.mayTrade(...a), parseSeat: (...a: Parameters<typeof real.parseSeat>) => h.seatNow?.(a[3]) ?? real.parseSeat(...a) }; });
const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: 5_000_000_000n as bigint | null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanAccount: () => ({ ...acc, actions: { busy: null }, quoteDecimals: 6, vault: null, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }),
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: {}, error: null } }),
  useLeanMarkets: () => ({ items: h.items, lpResults: [], pressCount: 0, busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null }),
}));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
import { FeesToLiquidity } from "@/components/lean/addons/FeesToLiquidity";
import { LaunchRisk } from "@/components/lean/addons/LaunchSettings";
import { SeatTicket } from "@/components/lean/addons/SeatTicket";
import LeanMyMarkets from "@/components/lean/app/pages/LeanMyMarkets";
import { NOT_WAITING, addFeesFlow, rememberFeesTo } from "@/lib/engine/addons/launcher/reinvest";
import { readEarnings, type Earnings } from "@/lib/engine/addons/launcher/earnings";
import { depositUnclear } from "@/lib/engine/addons/views/enable";
import { openQty } from "@/lib/engine/addons/seat/cost";
import { LIFE, Lane, type Socket } from "@/lib/engine/addons/seat/servers";
import { seatOrder, type TradeDeps } from "@/lib/engine/addons/seat/flow";
import { CALLED_OFF, FORCED, NOT_IN_TIME, NO_NEW_PRICE, PART_CLOSED, PART_CLOSED_BOTH, POOL_NOT_IN_TIME, POOL_PRICE_OLD, closeSaid, whyNotFilled } from "@/lib/engine/addons/seat/words";
import { usePoolPrice } from "@/lib/live/page-price";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const U = 1_000_000n, key = () => Keypair.generate().publicKey, me = key();
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
beforeEach(() => { vi.useFakeTimers(); __forgetTypedForTest(); window.localStorage.clear(); Object.assign(h, { mode: "unclear", sends: [], real: false, fees: null, record: null, market: null, seatNow: null, items: [] }); h.wallet = { publicKey: me }; acc.wallet = me; h.chain = { stage: "ready", lpEquity: 1_000n * U, lpAuth: me, cfg: { lpAuth: me, lpPortfolio: key() }, walletBalance: 100n * U }; });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const earned = (o: Partial<Earnings> = {}): Earnings => ({ market: key(), record: key(), creator: me, claimable: 5n * U, claimed: 0n, shareBps: 6_800n, bufferBps: 1_200n, buffered: 0n, bufferWaits: 0n, ...o });

describe("1: the loss line says its condition", () => {
  it("$276 is the worst run with nobody pushing the price, in the same sentence", () => {
    render(<LaunchRisk />); expect(screen.getByTestId("launch-loss-tests").textContent).toContain("In our tests with nobody pushing the price, the worst run lost $276 of $1,000.");
  });
});

describe("2: an amount that the page filled in never outlives what waits in the market", () => {
  const box = async () => {
    const e = earned(), id = e.market.toBase58(), cache = new Map(); rememberFeesTo(id, "liquidity");
    const ui = (x: Earnings) => <SWRConfig value={{ provider: () => cache as never }}><FeesToLiquidity ctx={{} as never} wallet={me} e={x} after={async () => {}} /></SWRConfig>;
    const r = render(ui(e)); await tick(20);
    const input = () => screen.getByTestId(`fees-in-amount-${id}`) as HTMLInputElement, button = () => screen.getByTestId(`fees-in-add-${id}`) as HTMLButtonElement;
    return { input, button, waits: async (v: bigint) => { r.rerender(ui({ ...e, claimable: v })); await tick(20); }, press: async () => { fireEvent.click(button()); await tick(50); } };
  };
  it("an add that landed with its answer lost: nothing stays filled in, nothing goes a second time", async () => {
    const b = await box(); await b.press(); expect(b.input().value).toBe("");
    await b.waits(0n); await tick(95_000); expect([b.input().value, b.button().disabled]).toEqual(["", true]);
    await b.press(); expect(h.sends).toEqual([{ amount: 5n * U, filled: true }]);
  });
  it("an add that did not land: nothing is filled in until it is known, then what still waits", async () => {
    const b = await box(); await b.press(); expect(b.input().value).toBe(""); await tick(95_000); expect(b.input().value).toBe("5");
  });
  it("declined: the page's own amount still follows the chain", async () => {
    h.mode = "declined"; const b = await box(); await b.press(); await b.waits(7n * U); expect(b.input().value).toBe("7"); await b.waits(0n); expect(b.input().value).toBe("");
  });
  it.each(["declined", "unclear"])("an amount the person typed stays (%s)", async (mode) => {
    h.mode = mode; const b = await box(); fireEvent.change(b.input(), { target: { value: "3" } }); await b.press(); await b.waits(0n); await tick(95_000);
    expect(b.input().value).toBe("3"); expect(h.sends).toEqual([{ amount: 3n * U, filled: false }]);
  });
  /** the real press: the chain says `claimable` waits; the sender is the wallet's and the network's */
  const press = (claimable: bigint, filled: boolean) => {
    h.real = true; const market = key(); h.fees = new Map([[market.toBase58(), earned({ market, claimable })]]);
    const d = { ctx: { conn: {}, dep: {}, lean: { isTransientError: () => false, explainError: () => "refused" } }, wallet: { publicKey: me, signTransaction: async (t: unknown) => t }, sleep: async () => {},
      sender: async ({ wallet }: { wallet: { signTransaction: (t: unknown) => Promise<unknown> } }) => { await wallet.signTransaction({}); return "sig"; } } as never;
    return { market, sent: addFeesFlow(d, { market, record: key(), amount: 5n * U, filled }) };
  };
  it("the page's amount is refused when the chain no longer holds it (the page's read was behind): it is not taken from the wallet", async () => {
    await expect(press(0n, true).sent).rejects.toThrow(NOT_WAITING);
  });
  it("8: a typed amount goes from the wallet, and a confirmed add ends its own hold", async () => {
    const p = press(0n, false); expect(await p.sent).toEqual({ signature: "sig", amount: 5n * U }); expect(depositUnclear(p.market)).toBe(false);
  });
});

const F = fixtureLimits, P = F.market.markPrice, at = key();
const limits = { ...F, cfg: { ...F.cfg, ceilX100: 500n, lLaunch: 500n }, market: { ...F.market, imBps: 2_000n, mmBps: 1_000n } };
const item = (o: object = {}) => ({ address: at, label: "NEET", asset: "NEET", markPrice: P, limitsInput: limits, limits: { spreadBps: 100n, roomBuy: 100n * U, roomSell: 100n * U, maxLevX100: 500n }, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, position: null, status: 0, funding: { kind: "none" }, trading: { stage: "ready" }, ...o }) as unknown as MarketItem;
const view = (equity = 100n * U, seat: object = {}, positions: object[] = []) => ({ address: at, slot: 1000n, seat: { asked: false, forced: false, askQty: 0n, askSlot: 0n, ownSlot: 0n, keys: [], portfolio: at, ...seat }, account: { equity, capital: equity, lockedMargin: 0n, positions } });
const desk = (o: object = {}) => ({ view: view(), readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U }, mayTrade: true, knows: true, myKey: null, busy: null, status: null, trade: vi.fn(async () => true), close: async () => true, ...o }) as unknown as SeatDesk;
const ticket = (d: SeatDesk) => <SeatTicket it={item()} d={d} buys setBuys={() => {}} />;
const type = (value: string) => fireEvent.change(screen.getByTestId("seat-size-input"), { target: { value } });

describe("4: the market's own close is told as it is", () => {
  const long = [{ side: "long", size: U, notional: P, pnl: 0n }];
  it.each([["the market's", { forced: true, askSlot: 100n }, POOL_NOT_IN_TIME], ["the owner's", { askQty: 1n, ownSlot: 100n }, NOT_IN_TIME]] as const)("%s close that ran out", (_n, seat, said) => {
    render(ticket(desk({ view: view(100n * U, { asked: true, ...seat }, long) }))); expect(screen.getByTestId("seat-ask-over").textContent).toContain(said);
  });
  it("a press on it is answered in the same words; the owner's close keeps its own", () => {
    const no = (t: string) => new Error(t);
    expect([whyNotFilled(no(NOT_IN_TIME), false, true), whyNotFilled(no(NO_NEW_PRICE), false, true)]).toEqual([POOL_NOT_IN_TIME, POOL_PRICE_OLD]);
    expect([whyNotFilled(no(NOT_IN_TIME)), whyNotFilled(no(NO_NEW_PRICE))]).toEqual([NOT_IN_TIME, NO_NEW_PRICE]);
    expect(POOL_NOT_IN_TIME + POOL_PRICE_OLD).not.toMatch(/No price was agreed|since you asked/);
  });
  it("a part that went beside the market's close does not blame the liquidity", () => {
    const now = { held: 6n, asked: true };
    expect(closeSaid(10n, now, false, true).text).toBe(PART_CLOSED_BOTH); expect(PART_CLOSED_BOTH).not.toContain("liquidity");
    expect(closeSaid(10n, now).text).toBe(PART_CLOSED); expect(closeSaid(10n, { held: 10n, asked: false }, true).text).toBe(CALLED_OFF);
  });
  it("the price it closes at is not called the price now", () => { expect(FORCED).not.toContain("price now"); expect(FORCED).toContain("about a minute old"); });
});

describe("5: the smallest buy is worth the smallest order at the servers' price too", () => {
  it.each([0n, 21n, 25n, 29n, 90n])("the market's price %s bps above the servers'", (bps) => {
    const low = (P * (10_000n - bps)) / 10_000n, d = desk({ lane: { alive: 3, away: false, slot: 1000n, prices: [low, low, low], capUsd: 10_000n * U, minUsd: 5n * U } });
    render(ticket(d)); type("5"); fireEvent.click(screen.getByTestId("seat-submit"));
    const q = vi.mocked(d.trade).mock.calls[0]![0].qty; expect((q * low) / U).toBeGreaterThanOrEqual(5n * U); expect((q * low) / U).toBeLessThan(5_020_000n);
  });
  it("no further than 1% under the order's own price, whatever one server says", () => {
    expect(openQty(5n * U, P, 5n * U, P / 2n)).toBe(openQty(5n * U, P, 5n * U, (P * 99n) / 100n));
    expect(openQty(50n * U, P, 5n * U, P / 2n)).toBe((50n * U * U) / P); // a larger order is what was typed
  });
});

describe("7: the deposit is only said to be in while it is", () => {
  it("$0 in the seat: the room stays, the words go", () => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(128);
    const r = render(ticket(desk({ view: null, mayTrade: false }))); type("50"); fireEvent.click(screen.getByTestId("seat-submit"));
    r.rerender(ticket(desk())); expect(screen.getByTestId("seat-money-kept").textContent).toBe("Your deposit is in.");
    r.rerender(ticket(desk({ view: view(0n) }))); expect(screen.getByTestId("seat-money-kept").textContent).toBe(""); expect(screen.getByTestId("seat-money-kept").style.minHeight).toBe("128px");
    vi.restoreAllMocks();
  });
});

describe("8: guards that a row now notices", () => {
  it("an answer that is too old as it arrives is never on the page, not even until the next timer", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, headers: { get: () => null }, json: async () => ({ px: 1.5, ageMs: 6_001 }) })));
    const r = renderHook(() => usePoolPrice("Mtooold")); await act(async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); }); // no timer runs
    expect(r.result.current).toBeNull();
  });
  it.each([[0, false], [1, false], [2, true], [3, true]])("earnings of a market with status %i say ended %s", async (status, ended) => {
    const program = key(), cfg = key(), market = key(), record = key(), percolator = key();
    h.record = { cfg, market, creator: me, marketId: 1n, protocolBps: 2_000n, bufferBps: 1_200n, cumCreator: 0n, cumBuffer: 0n }; h.market = { marketId: 1n, status, rewardAccrued: 0n };
    const ctx = { dep: { launcher: { program, cfg } }, lean: { deployment: { programs: { percolator } } }, conn: { getMultipleAccountsInfo: async (k: PublicKey[]) => k.map((x) => ({ owner: x.equals(market) ? percolator : program, data: Buffer.alloc(8) })) } };
    expect((await readEarnings(ctx as never, [record])).get(market.toBase58())!.ended).toBe(ended);
  });
  it.each([["old", true], [undefined, false]] as const)("My markets, price check %s: the fees box warns %s", async (priceCheck, warns) => {
    const relay = { mode: 1, version: 3, fundCarry: 0n, carrySign: 0, halt: 0, multBps: 10_000n, minFundDt: 0n, cumFundE6: 0n, crankCount: 0n, lastPushSlot: 0n } as never;
    const fm = { markPrice: P, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 100n << 16n | 100n << 32n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
    const it0 = item({ address: key(), funding: fundingView(relay, fm, 1040n), riskCfg: key(), creator: me, record: key(), nowSlot: 1040n, priceCheck, trading: { stage: "ready", lpAuth: me, lpEquity: 100n * U } });
    h.items = [it0]; h.fees = new Map([[it0.address.toBase58(), earned({ market: it0.address })]]); rememberFeesTo(it0.address.toBase58(), "liquidity");
    render(<SWRConfig value={{ provider: () => new Map() }}><LeanMyMarkets /></SWRConfig>); await tick(100);
    expect(screen.getByTestId(`fees-in-${it0.address.toBase58()}`)).toBeTruthy(); expect(!!screen.queryByTestId(`fees-in-stale-${it0.address.toBase58()}`)).toBe(warns);
  });
});

describe("9: two tabs, a confirmed deposit in each", () => {
  it("neither tab says that a deposit is not confirmed", async () => {
    vi.useRealTimers();
    const tab = async () => { vi.resetModules(); return vi.importActual<typeof import("@/lib/engine/addons/views/enable")>("@/lib/engine/addons/views/enable"); };
    const m = key(), A = await tab(), B = await tab(); expect(A).not.toBe(B);
    const send = (E: typeof A, sig: string, gate: Promise<void>) => E.sendDeposit({ ctx: { conn: {}, dep: {}, lean: { isTransientError: () => false, explainError: () => "refused" } }, wallet: { publicKey: me, signTransaction: async (t: unknown) => t }, sleep: async () => {},
      sender: async ({ wallet }: { wallet: { signTransaction: (t: unknown) => Promise<unknown> } }) => { await wallet.signTransaction({}); await gate; return sig; } } as never, m, "x", async () => ({ label: "a", instructions: [], signers: [] }));
    let a!: () => void, b!: () => void; const ga = new Promise<void>((r) => { a = r; }), gb = new Promise<void>((r) => { b = r; });
    const pa = send(A, "a", ga), pb = send(B, "b", gb); await new Promise((r) => setTimeout(r, 20));
    a(); A.depositDone(m, await pa); expect([A.depositUnclear(m), B.depositUnclear(m)]).toEqual([true, true]);
    b(); B.depositDone(m, await pb); expect([A.depositUnclear(m), B.depositUnclear(m)]).toEqual([false, false]);
  });
});

describe("order life: 40 slots, and whatever waits for an order waits that long", () => {
  const pool = { cfg: key(), program: key() }, seat = { address: at, seat: { seq: 1n, asked: false, portfolio: at, keys: [] } as never };
  it("an order is signed for 40 slots, and the chain is read until it is past the last one (one slot a read)", async () => {
    let slot = 1000n, lasted = 0n;
    h.seatNow = () => ({ seq: 1n });
    const d = { pool, wallet: me, sleep: async () => {}, keys: { get: async () => ({ publicKey: key() }) }, ctx: { conn: { getAccountInfoAndContext: async () => ({ context: { slot: Number(slot++) }, value: {} }) } },
      lane: { slot: () => 1000n, send: async (_d: unknown, o: { madeSlot: bigint; lastSlot: bigint }) => { lasted = o.lastSlot - o.madeSlot; return { kind: "late" }; } } } as unknown as TradeDeps;
    const end = await seatOrder(d, { address: at, seat: { ...seat.seat, keys: [] } }, { buys: true, qty: U, worst: P });
    expect(lasted).toBe(40n); expect(LIFE).toBeLessThanOrEqual(50n); expect(end).toMatchObject({ kind: "refused", why: "late" });
  });
  it("an order with no answer at all is not given up while it can still fill, also with slots of 0.6 s", async () => {
    const socks: Socket[] = [], lane = new Lane(["a", "b", "c"], () => { const s: Socket = { readyState: 1, send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null }; socks.push(s); return s; });
    const shut = lane.open({ pool: key(), seat: at, portfolio: at }); socks.forEach((s) => s.onopen!());
    let ended = false; void lane.send({ pool: key(), seat: at, portfolio: at }, { seat: at, seq: 1n, qty: U, worst: P, buys: true, reduceOnly: false, madeSlot: 1n, lastSlot: 1n + LIFE }, { publicKey: key(), sign: async () => new Uint8Array(64) } as never).then(() => { ended = true; });
    await tick(Number(LIFE) * 600); expect(ended).toBe(false); shut();
  });
});
