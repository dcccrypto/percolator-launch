// @vitest-environment happy-dom
/** fa-6 (final review A, 26 Dec): one press at a time for each wallet and market. The guard in hooks/lean/addons/useSeat.ts `act` (`while (g.inflight)`) had no row that noticed when it was gone. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";

const mockState = vi.hoisted(() => ({
  wallet: null as null | { publicKey: PublicKey | null; signTransaction: (tx: any) => Promise<any> },
  lane: null as any,
  runPlan: vi.fn(),
  readSeatView: vi.fn(),
  readPool: vi.fn(),
}));

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => mockState.wallet ?? { publicKey: null } }));
vi.mock("@/lib/engine/addons/context", async (o) => ({ ...(await o<object>()), runPlan: (...a: unknown[]) => mockState.runPlan(...a) }));
vi.mock("@/lib/engine/addons/seat/read", async (o) => ({ ...(await o<object>()), readPool: (...a: unknown[]) => mockState.readPool(...a), readSeatView: (...a: unknown[]) => mockState.readSeatView(...a) }));
vi.mock("@/lib/engine/addons/seat/servers", async (o) => ({ ...(await o<Record<string, unknown>>()), laneFor: () => mockState.lane }));

import { CLOSE_HELD, useSeat } from "@/hooks/lean/addons/useSeat";
import { deriveSeat } from "@/lib/engine/addons/seat/orders";
import { moneyMoved, useOrderToast } from "@/components/lean/app/terminal/order-toast";
import { Toaster, __clearToastsForTest } from "@/components/lean/kit/toast";

const U = 1_000_000n, k = () => Keypair.generate().publicKey;
const wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;

function setup() {
  const riskProg = k(), coreProg = k(), dex = k(), walletA = k(), cfgA = k(), cfgB = k(), mktA = k(), mktB = k();
  const poolA = { program: riskProg, cfg: cfgA, percolator: coreProg, dex, market: mktA, lpPortfolio: k(), rcPda: k() };
  const poolB = { program: riskProg, cfg: cfgB, percolator: coreProg, dex, market: mktB, lpPortfolio: k(), rcPda: k() };
  mockState.readPool.mockImplementation(async (_c: any, cfg: PublicKey) => ({ pool: cfg.equals(cfgA) ? poolA : poolB, cfg: {} }));
  const mkView = (pool: typeof poolA, owner: PublicKey) => ({
    address: deriveSeat(riskProg, pool.cfg, owner)[0],
    seat: { wallet: owner, owner, asked: false, forced: false, askSlot: 0n, askTime: 0n, askQty: 0n, seq: 1n, keys: [], portfolio: k() },
    account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: [] },
    slot: 100n, at: Date.now(),
  });
  mockState.readSeatView.mockImplementation(async (_c: any, pool: typeof poolA, owner: PublicKey) => mkView(pool, owner));
  mockState.lane = { state: () => ({ alive: 3, away: false, slot: 100n, prices: [100n * U, 100n * U], capUsd: 10_000n * U, minUsd: 5n * U }), subscribe: () => () => {}, open: () => () => {}, slot: () => 100n };
  mockState.wallet = { publicKey: walletA, signTransaction: async (t) => t };
  const ctx = { conn: { getSignatureStatus: async () => ({ value: { slot: 101 } }) }, dep: { risk: { program: riskProg }, orderServers: ["ws://f02"] } } as any;
  const itemA = { riskCfg: cfgA, bySeat: true, seat: mkView(poolA, walletA), asset: "AAA" } as any;
  const itemB = { riskCfg: cfgB, bySeat: true, seat: mkView(poolB, walletA), asset: "BBB" } as any;
  return { riskProg, walletA, cfgB, ctx, itemA, itemB };
}

const U1 = 10n * U;
describe("a second press on the same wallet and market while the first one is out", () => {
  beforeEach(() => vi.clearAllMocks()); afterEach(() => cleanup());
  const open = async () => {
    const t = setup(); const { result } = renderHook(() => useSeat(t.ctx, t.itemA, async () => {}), { wrapper: wrap }); await waitFor(() => expect(result.current.view).toBeTruthy());
    let finish!: (ok: boolean) => void; mockState.runPlan.mockImplementationOnce(() => new Promise((res, rej) => { finish = (ok) => (ok ? res({ signature: "sigA", plan: { label: "deposit", closes: false } }) : rej(new Error("declined"))); })); mockState.runPlan.mockResolvedValue({ signature: "sigB", plan: { label: "deposit", closes: false } });
    return { result, finish: (ok: boolean) => finish(ok) };
  };
  it("two clicks in the same moment, before anything was drawn again: one request to the wallet", async () => {
    const { result, finish } = await open(), said: string[] = []; let one!: Promise<boolean>, two!: Promise<boolean>;
    act(() => { one = result.current.enter(U1, false, (o) => said.push(`one ${o}`)); two = result.current.enter(U1, false, (o) => said.push(`two ${o}`)); });
    await waitFor(() => expect(mockState.runPlan).toHaveBeenCalled()); await act(async () => { await new Promise((r) => setTimeout(r, 30)); }); expect(mockState.runPlan).toHaveBeenCalledTimes(1); expect(said).toEqual(["two failed"]);
    await act(async () => { finish(true); await one; await two; }); expect(await two).toBe(false); expect(mockState.runPlan).toHaveBeenCalledTimes(1);
  });
  it("a different button of the same market waits too, and once the first press is over the next one goes", async () => {
    const { result, finish } = await open(); let one!: Promise<boolean>; act(() => { one = result.current.enter(U1, false); }); await waitFor(() => expect(mockState.runPlan).toHaveBeenCalledTimes(1)); expect(result.current.busy).not.toBeNull();
    let two = true; await act(async () => { two = await result.current.leave(U1); }); expect(two).toBe(false); expect(mockState.runPlan).toHaveBeenCalledTimes(1);
    await act(async () => { finish(false); await one; }); await waitFor(() => expect(result.current.busy).toBeNull()); await act(async () => { await result.current.enter(U1, false); }); expect(mockState.runPlan).toHaveBeenCalledTimes(2);
  });
});

/** ux-eyes2-1226, 26 Dec: a wallet with 0.00002 SOL was told "It may still go through" about an order that was never built. Whether a press left the browser is known from what it did, not from its words */
describe("a press that ended before the wallet was asked says that no money moved", () => {
  beforeEach(() => vi.clearAllMocks()); afterEach(() => cleanup());
  const end = async (run: (d: { wallet: { signTransaction(t: unknown): Promise<unknown> } }) => Promise<never>) => {
    const t = setup(); const { result } = renderHook(() => useSeat(t.ctx, t.itemA, async () => {}), { wrapper: wrap }); await waitFor(() => expect(result.current.view).toBeTruthy());
    mockState.runPlan.mockImplementationOnce((d) => run(d as never)); await act(async () => { await result.current.enter(U1, false); }); const s = result.current.status!; expect(s.tone).toBe("bad"); return moneyMoved(s);
  };
  const NO_SOL = "Insufficient SOL for transaction fees and account rent. Balance: 0.000020 SOL, Required: ~0.012800 SOL (base fee: 5000 lamports). Please add at least 0.012780 SOL to your wallet.";
  it.each([NO_SOL, "token refused: custom 1 (1)", "You have no account in this market.", "Words nobody has thought of."])("%s", async (text) => { expect(await end(async () => { throw new Error(text); })).toBe(false); });
  it("control: once the wallet was asked, words that say nothing stay not known", async () => { expect(await end(async (d) => { await d.wallet.signTransaction({}); throw new Error("Words nobody has thought of."); })).toBeNull(); });
});

/** ux-eyes2-1226, 26 Dec: PENGU pressed, Bonk opened while the wallet was still open: "Waiting for your wallet…" stood for ever under PENGU and under an order for Bonk that nobody made */
describe("a press whose market has left the screen ends in its own toast", () => {
  beforeEach(() => vi.clearAllMocks()); afterEach(() => { cleanup(); act(() => __clearToastsForTest()); });
  const toasts = () => screen.queryAllByTestId("order-toast").map((x) => [x.getAttribute("data-stage"), x.textContent]);
  const go = async () => {
    const t = setup(); let desk!: ReturnType<typeof useSeat>, finish!: (e?: Error) => void;
    const Page = ({ it: x }: { it: typeof t.itemA }) => { desk = useSeat(t.ctx, x, async () => {}); useOrderToast(desk, x.asset, () => `Long ${x.asset} · $30.00`, x.asset); return null; };
    const ui = (x: typeof t.itemA | null) => <SWRConfig value={{ provider: () => new Map() }}>{x && <Page it={x} />}<Toaster /></SWRConfig>;
    const r = render(ui(t.itemA)); await waitFor(() => expect(desk.view).toBeTruthy());
    mockState.runPlan.mockImplementationOnce(({ press, onStatus }: { press: { check(): void }; onStatus(s: string): void }) => new Promise((res, rej) => { onStatus("Waiting for your wallet…"); finish = (e) => { try { if (e) throw e; press.check(); res({ signature: "sigA", plan: { label: "deposit", closes: false } }); } catch (x) { rej(x); } }; }));
    let one!: Promise<boolean>; act(() => { one = desk.enter(U1, false); }); await waitFor(() => expect(toasts()).toEqual([["sign", expect.stringMatching(/^Add money · AAA.*Waiting for your wallet/)]]));
    return { show: async (x: "A" | "B" | null) => { r.rerender(ui(x === "A" ? t.itemA : x === "B" ? t.itemB : null)); await act(async () => { await new Promise((y) => setTimeout(y, 20)); }); }, finish: async (e?: Error) => { await act(async () => { finish(e); await one; await new Promise((y) => setTimeout(y, 20)); }); }, desk: () => desk };
  };
  it("another market: one toast, still under its own name, and it says that nothing was sent", async () => {
    const p = await go(); await p.show("B"); expect(toasts()).toEqual([["sign", expect.stringContaining("Add money · AAA")]]); expect(p.desk().status).toBeNull();
    await p.finish(); expect(toasts()).toEqual([["failed", expect.stringMatching(/^Add money · AAA.*after you pressed.*No money moved\./)]]);
  });
  it("and back again before the wallet answers: the same toast", async () => { const p = await go(); await p.show("B"); await p.show("A"); expect(toasts()).toHaveLength(1); await p.finish(new Error("User rejected the request.")); expect(toasts()).toEqual([["failed", expect.stringMatching(/^Add money · AAA.*declined/)]]); });
  it("the whole page gone: the same", async () => { const p = await go(); await p.show(null); expect(toasts()).toHaveLength(1); await p.finish(new Error("User rejected the request.")); expect(toasts()).toEqual([["failed", expect.stringMatching(/^Add money · AAA.*declined.*No money moved/)]]); });
});

/** one press, one toast: a press that was not made has a line of its own */
describe("a press that is not made says so beside the press that is out, not in its place", () => {
  beforeEach(() => vi.clearAllMocks()); afterEach(() => { cleanup(); act(() => __clearToastsForTest()); sessionStorage.clear(); });
  const toasts = () => screen.queryAllByTestId("order-toast").map((x) => [x.getAttribute("data-stage"), x.textContent ?? ""] as const), kept = () => Array.from({ length: sessionStorage.length }, (_, i) => sessionStorage.key(i)!).filter((x) => x.startsWith("pco-press:"));
  const go = async () => {
    const t = setup(); let desk!: ReturnType<typeof useSeat>, finish!: (ok: boolean) => void, says!: (s: string) => void;
    const Page = () => { desk = useSeat(t.ctx, t.itemA, async () => {}); useOrderToast(desk, "AAA", () => "Long AAA · $30.00"); return null; };
    render(<SWRConfig value={{ provider: () => new Map() }}><Page /><Toaster /></SWRConfig>); await waitFor(() => expect(desk.view).toBeTruthy());
    mockState.runPlan.mockImplementationOnce(({ onStatus }: { onStatus(s: string): void }) => new Promise((res, rej) => { says = onStatus; onStatus("Waiting for your wallet…"); finish = (ok) => (ok ? res({ signature: "sigA", plan: { label: "deposit", closes: false } }) : rej(new Error("User rejected the request."))); }));
    let one!: Promise<boolean>; act(() => { one = desk.enter(U1, false); }); await waitFor(() => expect(toasts()).toHaveLength(1));
    const close = async () => { await act(async () => { expect(await desk.close(100n * U)).toBe(false); }); };
    const end = async (ok: boolean) => { await act(async () => { finish(ok); await one; await new Promise((y) => setTimeout(y, 20)); }); };
    return { close, end, says: async (s: string) => { await act(async () => { says(s); }); } };
  };
  it("the money's toast and its note stay; the close has one line of its own, without a word about money", async () => {
    const p = await go(); await p.close();
    expect(toasts().map((x) => x[0])).toEqual(["sign", "failed"]);
    expect(toasts()[0]![1]).toContain("Add money · AAA"); expect(toasts()[0]![1]).toContain("Waiting for your wallet");
    expect(toasts()[1]![1]).toContain("Close · AAA"); expect(toasts()[1]![1]).toContain(CLOSE_HELD); expect(toasts()[1]![1]).not.toMatch(/No money moved|Money moved/);
    expect(kept()).toHaveLength(1);
  });
  it("pressed twice it stands once, the press that is out goes on in its own toast and ends there", async () => {
    const p = await go(); await p.close(); await p.close(); expect(toasts()).toHaveLength(2);
    await p.says("Confirming…"); expect(toasts()[0]![1]).toContain("Confirming…"); expect(toasts()).toHaveLength(2);
    await p.end(false); expect(toasts()[0]![0]).toBe("failed"); expect(toasts()[0]![1]).toMatch(/^Add money · AAA.*declined.*No money moved\./); expect(kept()).toHaveLength(0);
  });
});
