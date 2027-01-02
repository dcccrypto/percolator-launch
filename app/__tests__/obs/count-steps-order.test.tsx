// @vitest-environment happy-dom
/** Where visitors stop: an order pressed and filled (useSeat), a launch begun and a market made (useTokenLaunch). The real hooks; the chain and the price servers are stand-ins. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";

const S = vi.hoisted(() => ({ wallet: null as unknown, seat: null as unknown, end: null as unknown, launch: async (): Promise<unknown> => null }));
const k = () => Keypair.generate().publicKey, U = 1_000_000n;
const K = { cfg: k(), program: k(), market: k(), at: k(), trader: k() };
const LANE = { state: () => ({ alive: 3, away: false, slot: 1000n, prices: [U, U, U], capUsd: null, minUsd: null }), subscribe: () => () => {}, open: () => () => {}, slot: () => 1000n };
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: S.wallet, signTransaction: async (x: unknown) => x, signAllTransactions: async (x: unknown) => x }) }));
vi.mock("@/lib/engine/addons/seat/keys", () => ({ browserKeys: () => ({ get: async () => ({ publicKey: K.trader, kept: true, sign: async () => new Uint8Array(64) }), make: async () => null, put: async () => {}, drop: async () => {} }) }));
vi.mock("@/lib/engine/addons/seat/read", async (o) => ({ ...(await o<object>()), readPool: async () => ({ pool: { cfg: K.cfg, program: K.program, percolator: K.program, market: K.market } }), readSeatView: async () => S.seat }));
vi.mock("@/lib/engine/addons/seat/servers", async (o) => ({ ...(await o<object>()), laneFor: () => LANE }));
vi.mock("@/lib/engine/addons/seat/flow", async (o) => ({ ...(await o<object>()), seatOrder: async () => S.end }));
vi.mock("@/lib/engine/addons/token-launch", async (o) => ({ ...(await o<object>()), launchTokenFlow: () => S.launch(), unfinishedHere: async () => [] }));
vi.mock("@/lib/engine/addons/launcher/just-launched", () => ({ noteLaunched: () => {} }));
vi.mock("@/lib/engine/scan", async (o) => ({ ...(await o<object>()), rememberAccount: async () => {} }));

import { COUNT_PATH, resetSteps } from "@/lib/obs/steps";
import { useSeat } from "@/hooks/lean/addons/useSeat";
import { useTokenLaunch } from "@/hooks/lean/addons/useTokenLaunch";

let sent: string[] = [];
const wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;
beforeEach(() => {
  sent = []; sessionStorage.clear(); localStorage.clear(); resetSteps();
  vi.stubEnv("NEXT_PUBLIC_LEAN_ERROR_FALLBACK", "1");
  vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL, init: RequestInit) => { if (String(url) === COUNT_PATH) sent.push((JSON.parse(String(init.body)) as { step: string }).step); return new Response(null, { status: 204 }); }));
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const desk = async () => {
  S.wallet = k();
  S.seat = { address: K.at, slot: 5n, at: Date.now(), seat: { wallet: S.wallet, seq: 1n, asked: false, portfolio: k(), keys: [{ place: 0, key: K.trader, end: 1n << 40n }] }, account: { capital: 500n * U, equity: 500n * U, lockedMargin: 0n, positions: [] } };
  const ctx = { dep: { risk: { program: K.program }, orderServers: ["ws://a", "ws://b", "ws://c"] }, conn: { getSlot: async () => 1000, getSignatureStatus: async () => ({ value: { slot: 1 } }) }, lean: {} } as never;
  const r = renderHook(() => useSeat(ctx, { riskCfg: K.cfg, bySeat: true, seat: undefined, asset: "AAA", address: K.market, official: true } as never, async () => {}), { wrapper: wrap });
  await waitFor(() => expect(r.result.current.view).toBeTruthy());
  return r;
};
const order = { buys: true, qty: 5n * U, worst: 2n * U, reduceOnly: false } as never;

describe("an order", () => {
  it("filled: pressed and filled", async () => {
    S.end = { kind: "filled", fill: { sig: "S", qty: 5n * U, px: U } };
    const r = await desk(); let ok = false;
    await act(async () => { ok = await r.result.current.trade(order); });
    expect(ok).toBe(true); expect(sent).toEqual(["order_pressed", "order_filled"]);
  });
  it("refused: pressed, not filled", async () => {
    S.end = { kind: "refused", why: "x", text: "stand-in" };
    const r = await desk(); let ok = true;
    await act(async () => { ok = await r.result.current.trade(order); });
    expect(ok).toBe(false); expect(r.result.current.status?.text).toBe("stand-in"); expect(sent).toEqual(["order_pressed"]); // it went as far as the price servers
  });
  it("a close is not an order of this count", async () => {
    S.end = { kind: "filled", fill: { sig: "S", qty: 5n * U, px: U } };
    const r = await desk();
    await act(async () => { await r.result.current.trade({ ...(order as object), reduceOnly: true } as never); });
    expect(sent).toEqual([]);
  });
});

describe("a launch", () => {
  const press = async (wallet: unknown = k()) => {
    S.wallet = wallet;
    const ctx = { dep: { launcher: { program: K.program }, pushFeed: K.program }, conn: {} } as never, store = {} as never; // one object: a new one on every render reads the list again and again
    const r = renderHook(() => useTokenLaunch(ctx, null, undefined, store), { wrapper: wrap });
    await act(async () => { await r.result.current.launch({} as never, { mint: K.market.toBase58(), symbol: "PUMPY" }); });
  };
  it("that opens a market: begun and made", async () => {
    S.launch = async () => ({ market: K.market.toBase58(), record: K.at.toBase58() });
    await press(); expect(sent).toEqual(["launch_begun", "market_made"]);
  });
  it("that stops: begun only", async () => {
    S.launch = async () => { throw new Error("User rejected the request."); };
    await press(); expect(sent).toEqual(["launch_begun"]);
  });
  it("with no wallet nothing begins", async () => { await press(null); expect(sent).toEqual([]); });
});
