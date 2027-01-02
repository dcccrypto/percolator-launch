// @vitest-environment happy-dom
/** Pack C (rw-final-appc-1226-r1, FAIL 7.4): each finding with the reviewer's repro as a row. the real programs in engine/addons/one-split.it.test.ts. Its rows on the box "add your fees to the liquidity" (1, A) and on the fees block of a buffer market (6) went with those (one fee split, 26 Dec). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { Keypair, type Transaction } from "@solana/web3.js";

const h = vi.hoisted(() => ({ wallet: {} as object }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => h.wallet }));
const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: 5_000_000_000n as bigint | null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ ...acc, actions: { busy: null }, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
import { LaunchRisk } from "@/components/lean/addons/LaunchSettings";
import { SeatTicket } from "@/components/lean/addons/SeatTicket";
import { REFILL_PENDING, depositDone, depositUnclear, sendDeposit } from "@/lib/engine/addons/views/enable";
import { OLD_MS, choosePrice, usePoolPrice } from "@/lib/live/page-price";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const U = 1_000_000n, key = () => Keypair.generate().publicKey, me = key();
const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
beforeEach(() => { vi.useFakeTimers(); __forgetTypedForTest(); window.localStorage.clear(); h.wallet = { publicKey: me }; acc.wallet = me; });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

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
    render(ticket(desk(), item(o))); type("seat-money", "50"); expect(screen.getByTestId("seat-room").textContent).toBe(said);
  });
});

describe("7: what the page says about losses", () => {
  it("the two loss results of the tests stand on the page, not behind Risks", () => {
    render(<LaunchRisk />); const p = screen.getByTestId("launch-loss-tests"); expect(p.closest("details")).toBeNull(); expect(p.textContent).toContain("$276"); expect(p.textContent).toContain("If somebody pushes the price, you can lose all of it.");
  });
  it("a creator reads what the look at the pool's owners does not find", () => { render(<LaunchRisk />); expect(screen.getByTestId("launch-pool-look").textContent).toMatch(/no single owner.*Somebody who splits a share over several wallets is not found/); });
});

describe("8: the button does not move at the first trade", () => {
  it("what stood above it at the press still stands once the money is in: the money box and the SOL line, and no consent line came in between", () => {
    const r = render(ticket(desk({ view: null, mayTrade: false }))); type("seat-money", "50");
    const before = [screen.getByTestId("seat-rent").textContent, screen.getByTestId("seat-pays").textContent];
    fireEvent.click(screen.getByTestId("seat-submit")); r.rerender(ticket(desk({ busy: "buy" })));
    expect(screen.getByTestId("seat-money")).toBeTruthy();
    expect([screen.getByTestId("seat-rent").textContent, screen.getByTestId("seat-pays").textContent]).toEqual(before);
    expect(screen.queryByTestId("seat-consent")).toBeNull();
  });
  it("the SOL line says what the three accounts cost at the node's rate, and the app's own figure until the node has said it", () => {
    const line = (o: object) => { cleanup(); render(ticket(desk({ view: null, mayTrade: false, ...o }))); type("seat-money", "50"); return screen.getByTestId("seat-rent").textContent; };
    expect(line({ rentPerByte: 2_575 })).toContain("About 0.006 SOL of it is used"); // seat and portfolio (320 and 904 bytes, 128 for each) x 2,575 = 3,811,000, and the record the program funds with 1,447,680: 0.00526 SOL
    expect(line({})).toContain("About 0.009 SOL of it is used");
  });
  it("a ticket that never had the SOL line gets none while its order is out", () => {
    const r = render(ticket(desk())); type("seat-money", "50"); expect(screen.queryByTestId("seat-rent")).toBeNull();
    fireEvent.click(screen.getByTestId("seat-submit")); r.rerender(ticket(desk({ busy: "buy" }))); expect(screen.queryByTestId("seat-rent")).toBeNull();
  });
});
