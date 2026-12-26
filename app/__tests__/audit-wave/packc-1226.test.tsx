// @vitest-environment happy-dom
/** Pack C (rw-final-appc-1226-r1, FAIL 7.4): each finding with the reviewer's repro as a row. Finding 2 is in packc-1226-nokey.test.tsx, the real programs in engine/addons/second-cfg.it.test.ts. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { Keypair, type Transaction } from "@solana/web3.js";
import { SWRConfig } from "swr";

const h = vi.hoisted(() => ({ wallet: {} as object, chain: null as object | null }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => h.wallet }));
vi.mock("@/lib/engine/addons/views/enable", async (o) => ({ ...(await o<object>()), readEnableChain: async () => h.chain }));
const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: 5_000_000_000n as bigint | null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ ...acc, actions: { busy: null }, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
import { FeesToLiquidity } from "@/components/lean/addons/FeesToLiquidity";
import { MarketEarnings } from "@/components/lean/addons/CreatorEarnings";
import { LaunchRisk } from "@/components/lean/addons/LaunchSettings";
import { SeatTicket } from "@/components/lean/addons/SeatTicket";
import { rememberFeesTo } from "@/lib/engine/addons/launcher/reinvest";
import type { Earnings } from "@/lib/engine/addons/launcher/earnings";
import { REFILL_PENDING, depositDone, depositUnclear, sendDeposit } from "@/lib/engine/addons/views/enable";
import { OLD_MS, choosePrice, usePoolPrice } from "@/lib/live/page-price";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const U = 1_000_000n, key = () => Keypair.generate().publicKey, me = key();
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
beforeEach(() => { vi.useFakeTimers(); __forgetTypedForTest(); window.localStorage.clear(); h.wallet = { publicKey: me }; acc.wallet = me; h.chain = { stage: "ready", lpEquity: 1_000n * U, lpAuth: me, cfg: { lpAuth: me, lpPortfolio: key() }, walletBalance: 100n * U }; });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
const earned = (o: Partial<Earnings> = {}): Earnings => ({ market: key(), record: key(), creator: me, claimable: 5n * U, claimed: 0n, shareBps: 6_800n, bufferBps: 1_200n, buffered: 0n, bufferWaits: 0n, ...o });

describe("1: what was added to the liquidity is the chain's to say, not a note of this browser", () => {
  const box = async (e: Earnings) => {
    const id = e.market.toBase58(); rememberFeesTo(id, "liquidity");
    render(<SWRConfig value={{ provider: () => new Map() }}><FeesToLiquidity ctx={{} as never} wallet={me} e={e} after={async () => {}} /></SWRConfig>); await tick(20);
    return { value: (screen.getByTestId(`fees-in-amount-${id}`) as HTMLInputElement).value, all: screen.getByTestId(`fees-in-${id}`).textContent!, none: screen.queryByTestId(`fees-in-none-${id}`) };
  };
  it("the note of a deposit that never landed hides nothing: the fees still wait on chain and are offered", async () => {
    const e = earned(); window.localStorage.setItem(`percolator:fees-added:${e.market.toBase58()}:${me.toBase58()}`, `${5n * U}`);
    const b = await box(e); expect([b.value, b.none]).toEqual(["5", null]);
  });
  it("a cleared browser offers nothing that is in already: nothing waits, what was paid is said", async () => {
    const b = await box(earned({ claimable: 0n, claimed: 5n * U })); expect(b.value).toBe(""); expect(b.all).toContain("Paid to your wallet so far: $5.00"); expect(b.none!.textContent).toBe("Nothing waits in the market now.");
  });
  it("money of one's own put in earlier hides no later fee", async () => {
    const e = earned({ claimable: 100n * U, claimed: 5n * U }); window.localStorage.setItem(`percolator:fees-added:${e.market.toBase58()}:${me.toBase58()}`, `${505n * U}`); expect((await box(e)).value).toBe("100");
  });
});

describe("A (Risk): a market whose price is old says so before the press", () => {
  it.each([true, false])("stale %s", async (stale) => {
    const e = earned(), id = e.market.toBase58(); rememberFeesTo(id, "liquidity");
    render(<SWRConfig value={{ provider: () => new Map() }}><FeesToLiquidity ctx={{} as never} wallet={me} e={e} stale={stale} after={async () => {}} /></SWRConfig>); await tick(20);
    expect(screen.queryByTestId(`fees-in-stale-${id}`)?.textContent ?? null).toBe(stale ? "This market's price is old. If it has stopped for good, money you add comes out only after the market ends." : null);
  });
});

describe("4: a wallet window ends only the hold of its own deposit", () => {
  const unclear = () => new Error("Confirmation timeout (90s) — tx may still land. Check explorer: abc");
  /** one window: it waits until told, then signs (or is declined), then the send ends as said */
  const window_ = (market: ReturnType<typeof key>, ends: "declined" | "unclear" | "refused" | string) => {
    let go!: () => void; const told = new Promise<void>((r) => { go = r; });
    const d = { ctx: { conn: {}, dep: {}, lean: { isTransientError: () => false, explainError: () => "refused" } }, wallet: { publicKey: me, signTransaction: async (t: Transaction) => { if (ends === "declined") throw new Error("User rejected the request."); return t; } }, sleep: async () => {},
      sender: (async ({ wallet }: { wallet: { signTransaction: (t: unknown) => Promise<unknown> } }) => { await told; await wallet.signTransaction({}); if (ends === "unclear") throw unclear(); if (ends === "refused") throw new Error('Transaction failed: {"InstructionError":[0,{"Custom":108}]}'); return ends; }) } as never;
    const out = sendDeposit(d, market, "Adding", async () => ({ label: "add", instructions: [], signers: [] })).then((s) => s, (e: Error) => e.message);
    return { out, end: async () => { go(); return out; } };
  };
  it.each(["declined", "refused"] as const)("the second window is %s: the first one's deposit still holds the next press", async (other) => {
    const m = key(), a = window_(m, "unclear"), b = window_(m, other); await a.end(); await b.end();
    expect(depositUnclear(m)).toBe(true); expect(await window_(m, "s3").out).toBe(REFILL_PENDING);
  });
  it("the first window's deposit is confirmed while the second one's may still land: held", async () => {
    const m = key(), a = window_(m, "sig-a"), b = window_(m, "unclear"); await b.end(); expect(await a.end()).toBe("sig-a");
    depositDone(m, "sig-a"); expect(depositUnclear(m)).toBe(true);
  });
  it("one window: declined leaves no hold, and a confirmed deposit takes its own away", async () => {
    const m = key(); await window_(m, "declined").end(); expect(depositUnclear(m)).toBe(false);
    expect(await window_(m, "sig-b").end()).toBe("sig-b"); expect(depositUnclear(m)).toBe(true); depositDone(m, "sig-b"); expect(depositUnclear(m)).toBe(false); expect(window.localStorage.getItem(`percolator:refill:${m.toBase58()}`)).toBeNull();
  });
});

describe("3: a pool price is never on the page when it is older than it may be", () => {
  let mode: "ok" | "fail" | "hang" = "ok", ageMs = 100, at = 0;
  const stub = () => vi.stubGlobal("fetch", vi.fn(async () => { if (mode === "ok") { at = Date.now(); return new Response(JSON.stringify({ px: 1.5, ageMs })); } if (mode === "fail") return new Response("", { status: 503 }); return new Promise((_r, no) => setTimeout(() => no(new Error("timeout")), 4_000)); }));
  it.each([["fail", 100], ["hang", 100], ["fail", 2_900], ["hang", 2_900], ["hang", 5_900]] as const)("the read %ss, the answer %i ms old", async (bad, age) => {
    stub(); mode = "ok"; ageMs = age; const r = renderHook(() => usePoolPrice(`M${bad}${age}`)); await tick(3_000); expect(r.result.current).toBe(1.5);
    mode = bad; let n = 0; while (r.result.current !== null && n++ < 600) await tick(100);
    expect(Date.now() - (at - age)).toBeLessThanOrEqual(OLD_MS + 100);
  });
  it("8: an answer that is too old as it arrives is not shown at all", async () => {
    stub(); mode = "ok"; ageMs = Number(OLD_MS) + 1; const r = renderHook(() => usePoolPrice("Mold")); await tick(100); expect(r.result.current).toBeNull();
  });
  it("8: with no live price from the servers there is no pool price", () => {
    const servers = { px: 100n * U, state: "stale" } as never; expect(choosePrice(servers, 100, 1n)).toMatchObject({ from: "chain", px: 100n * U });
  });
});

const F = fixtureLimits, P = F.market.markPrice, at = key();
const limits = { ...F, cfg: { ...F.cfg, ceilX100: 500n, lLaunch: 500n }, market: { ...F.market, imBps: 2_000n, mmBps: 1_000n } };
const item = (o: object = {}) => ({ address: at, label: "NEET", asset: "NEET", markPrice: P, limitsInput: limits, limits: { spreadBps: 100n, roomBuy: 100n * U, roomSell: 100n * U, maxLevX100: 500n }, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, position: null, status: 0, funding: { kind: "none" }, trading: { stage: "ready" }, ...o }) as unknown as MarketItem;
const view = () => ({ address: at, seat: { asked: false, askTime: 0n, askSlot: 0n, keys: [], portfolio: at }, account: { equity: 100n * U, capital: 100n * U, lockedMargin: 0n, positions: [] } });
const desk = (o: object = {}) => ({ view: view(), readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U }, mayTrade: true, knows: true, myKey: null, busy: null, status: null, trade: async () => true, close: async () => true, ...o }) as unknown as SeatDesk;
const ticket = (d: SeatDesk, it0 = item()) => <SeatTicket it={it0} d={d} buys setBuys={() => {}} />;
const type = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } });

describe("5: room to buy knows Core's own count of contracts", () => {
  it.each([["no limit near", {}, "$10,000"], ["Core's limit leaves less", { coreState: { maxOi: 800_000n, oiLong: 0n, oiShort: 0n } }, "$80"], ["Core's limit is reached", { coreState: { maxOi: 800_000n, oiLong: 800_000n, oiShort: 0n } }, "$0"]] as const)("%s", (_n, o, said) => {
    render(ticket(desk(), item(o))); type("seat-size-input", "50"); expect(screen.getByTestId("seat-room").textContent).toBe(said);
  });
});

describe("6 and 7: what the page says about fees and losses", () => {
  it("an ended buffer market does not say its fees are on the way to the buffer", () => {
    const x = earned({ claimable: 0n, shareBps: 0n, bufferBps: 8_000n, bufferWaits: 4n * U, ended: true });
    render(<MarketEarnings e={x} c={{ claim: async () => {}, busy: null, said: null } as never} />);
    const t = document.body.textContent!; expect(t).not.toContain("on its way"); expect(t).toContain("Market ended: the fees left go to the protocol.");
  });
  it("the two loss results of the tests stand on the page, not behind Risks", () => {
    render(<LaunchRisk />); const p = screen.getByTestId("launch-loss-tests"); expect(p.closest("details")).toBeNull(); expect(p.textContent).toContain("$276"); expect(p.textContent).toContain("even $1,000 is not safe");
  });
});

describe("8: the button does not move at the first trade", () => {
  it("what stood above it (money box, consent line) keeps its room once the deposit is in", () => {
    const tall = vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(128);
    const r = render(ticket(desk({ view: null, mayTrade: false }))); type("seat-size-input", "50"); expect(screen.queryByTestId("seat-money-kept")).toBeNull();
    fireEvent.click(screen.getByTestId("seat-submit")); r.rerender(ticket(desk()));
    expect(screen.queryByTestId("seat-money")).toBeNull(); expect(screen.getByTestId("seat-money-kept").style.minHeight).toBe("128px");
    expect(screen.queryByTestId("seat-consent")).toBeNull(); expect(screen.getByTestId("seat-consent-kept").style.minHeight).toBe("128px");
    tall.mockRestore();
  });
  it("a ticket that never had them keeps no room", () => {
    render(ticket(desk())); type("seat-size-input", "50"); fireEvent.click(screen.getByTestId("seat-submit"));
    expect(screen.queryByTestId("seat-money-kept")).toBeNull(); expect(screen.queryByTestId("seat-consent-kept")).toBeNull();
  });
});
