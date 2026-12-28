// @vitest-environment happy-dom
/** "Price now" in the order box: for a visitor without a wallet it was the chain's own price, older than the servers' price in the header (PENGU, 28 Dec 2026: header moved, box stood still) */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";
import type { LaneState } from "@/lib/engine/addons/seat/servers";

const h = vi.hoisted(() => ({ me: null as unknown, lane: null as unknown, asked: [] as unknown[] }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: h.me }) }));
vi.mock("@/lib/engine/addons/seat/read", async (o) => ({ ...(await o<object>()), readPool: () => new Promise(() => {}), readSeatView: () => new Promise(() => {}) }));
vi.mock("@/lib/engine/addons/seat/servers", async (o) => ({ ...(await o<object>()), laneFor: () => h.lane }));
import { useSeat } from "@/hooks/lean/addons/useSeat";

const k = () => Keypair.generate().publicKey, A = k(), B = k(), program = k(), wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;
const ctx = { conn: {}, dep: { risk: { program }, orderServers: ["wss://visitor.test"] } } as never, item = (riskCfg: PublicKey | null) => ({ riskCfg, bySeat: true, asset: "T" }) as never;
let says: Map<string, bigint[]>, hears: Set<() => void>, watched: string[], opened: string[], base: Partial<LaneState>;
const say = (pool: PublicKey, ...p: bigint[]) => act(() => { says.set(pool.toBase58(), p); hears.forEach((f) => f()); });
beforeEach(() => {
  says = new Map(); hears = new Set(); watched = []; opened = []; base = {}; h.me = null;
  h.lane = {
    state: (p: PublicKey): LaneState => ({ alive: 3, away: false, slot: 100n, prices: says.get(p.toBase58()) ?? [], capUsd: 900n, minUsd: 5n, ...base }), slot: () => 100n,
    subscribe: (f: () => void) => { hears.add(f); return () => { hears.delete(f); }; },
    watch: (p: PublicKey) => { watched.push(p.toBase58()); return () => { watched.splice(watched.indexOf(p.toBase58()), 1); }; },
    open: (d: { pool: PublicKey }) => { opened.push(d.pool.toBase58()); return () => { opened.splice(opened.indexOf(d.pool.toBase58()), 1); }; },
  };
});
afterEach(cleanup);
const desk = (it0: PublicKey | null) => renderHook(({ it }) => useSeat(ctx, item(it), async () => {}), { initialProps: { it: it0 }, wrapper: wrap });

describe("the order box of a visitor without a wallet", () => {
  it("has the servers' prices and limits, and follows them", () => {
    says.set(A.toBase58(), [100n, 101n]); const { result } = desk(A);
    expect(result.current.lane).toMatchObject({ prices: [100n, 101n], capUsd: 900n, minUsd: 5n });
    say(A, 102n, 103n); expect(result.current.lane.prices).toEqual([102n, 103n]);
    say(A); expect(result.current.lane.prices).toEqual([]); // no two servers agree: no price
  });
  it("goes along to another market and leaves no line open", () => {
    says.set(A.toBase58(), [100n, 101n]); says.set(B.toBase58(), [7n, 8n]); const { result, rerender, unmount } = desk(A);
    rerender({ it: B }); expect(result.current.lane.prices).toEqual([7n, 8n]); expect(watched).toEqual([B.toBase58()]);
    rerender({ it: null }); expect(result.current.lane.prices).toEqual([]); expect(watched).toEqual([]);
    rerender({ it: A }); unmount(); expect(watched).toEqual([]); expect(hears.size).toBe(0);
  });
  it("no market is ever drawn with the price of the one before", () => {
    says.set(A.toBase58(), [100n, 101n]); says.set(B.toBase58(), [7n, 8n]); const drawn: string[] = [];
    const { rerender } = renderHook(({ it }) => { const d = useSeat(ctx, item(it), async () => {}); drawn.push(`${it === A ? "A" : "B"} ${d.lane.prices.join()}`); }, { initialProps: { it: A }, wrapper: wrap });
    rerender({ it: B }); expect(drawn).toContain("B 7,8"); expect(drawn).not.toContain("B 100,101");
  });
  it("a wallet that goes away or connects: each ends on its own state, with one line open", async () => {
    says.set(A.toBase58(), [100n, 101n]); h.me = k(); const drawn: [boolean, bigint | null][] = [];
    const { rerender } = renderHook(({ it }) => { const d = useSeat(ctx, item(it), async () => {}); drawn.push([!!h.me, d.lane.slot]); return d; }, { initialProps: { it: A }, wrapper: wrap });
    await waitFor(() => expect(opened).toEqual([A.toBase58()])); h.me = null; rerender({ it: A }); expect(opened).toEqual([]); expect(watched).toEqual([A.toBase58()]); expect(drawn.at(-1)).toEqual([false, null]);
    h.me = k(); rerender({ it: A }); await waitFor(() => expect(opened).toEqual([A.toBase58()])); expect(watched).toEqual([]); expect(drawn.at(-1)).toEqual([true, 100n]);
  });
  it("only listens: no seat is asked for, and nothing is said of servers that are away", () => {
    base = { alive: 0, away: true, unknown: true }; const { result } = desk(A);
    expect(opened).toEqual([]); expect(result.current.view).toBeUndefined(); expect(result.current.lane).toMatchObject({ away: false, slot: null }); expect(result.current.lane.unknown).toBeUndefined();
  });
  it("with a wallet the seat's own line takes its place", async () => {
    says.set(A.toBase58(), [100n, 101n]); const { result, rerender } = desk(A); expect(watched).toEqual([A.toBase58()]);
    h.me = k(); rerender({ it: A }); await waitFor(() => expect(opened).toEqual([A.toBase58()]));
    expect(watched).toEqual([]); expect(result.current.lane).toMatchObject({ alive: 3, slot: 100n, prices: [100n, 101n] });
  });
});
