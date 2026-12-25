// @vitest-environment happy-dom
/** A press told that the position moved, while the list is slow to show it: the next REDUCING press of that wallet may act on what was read, once. Nothing else may. */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { act, renderHook, cleanup } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";

const cfg = Keypair.generate().publicKey, walletA = Keypair.generate().publicKey, walletB = Keypair.generate().publicKey;
const h = vi.hoisted(() => ({ me: null as unknown, list: 10n, chain: 4n, sent: [] as bigint[] }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: h.me, signTransaction: async (t: unknown) => t }) }));
vi.mock("@/lib/engine/addons/views/read", async (o) => ({
  ...(await o<object>()), readMarketItems: async () => [{ riskCfg: cfg, relayCfg: null, limitsInput: { taker: { signed: h.list } } }],
  visibleItems: (x: unknown) => x, listIncomplete: () => false, feedUnchecked: () => false, uncheckedKey: () => "", closedMarketsOf: () => [],
}));
vi.mock("@/lib/engine/addons/views/market-stale", async (o) => ({ ...(await o<object>()), closeNote: () => null }));
// the flow as far as the press goes: it reads the position, asks the press, sends
vi.mock("@/lib/engine/addons/views/rc", async (o) => ({ ...(await o<object>()), rcTradeFlow: async (d: { press: { holds: (n: bigint) => void } }, a: { qty: bigint }) => { d.press.holds(h.chain); h.sent.push(a.qty); return {}; } }));

import { useMarketLimits } from "@/hooks/lean/addons/useMarketLimits";

const wrapper = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>;
const settled = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
const start = async () => { const hook = renderHook(() => useMarketLimits({} as never, h.me as never), { wrapper }); await settled(); return hook; };
type Hook = Awaited<ReturnType<typeof start>>;
const reduce = async (x: Hook) => { await act(async () => { await x.result.current.trade(cfg, false, 15n); }); };
const open = async (x: Hook) => { await act(async () => { await x.result.current.trade(cfg, false, 15n, 1n); }); };

beforeEach(() => { h.me = walletA; h.list = 10n; h.chain = 4n; h.sent = []; });
afterEach(() => cleanup());

describe("what a press was told", () => {
  it("the next reducing press acts on it", async () => {
    const x = await start(); await reduce(x); expect(h.sent).toEqual([]); expect(x.result.current.actionError).toContain("it is smaller now");
    await reduce(x); expect(h.sent).toEqual([15n]);
  });
  it("never for an order that opens: it is bound to the screen, however often it is pressed", async () => {
    const x = await start(); await open(x); await open(x); expect(h.sent).toEqual([]);
    await reduce(x); await open(x); expect(h.sent).toEqual([]);
  });
  it("never for another wallet", async () => {
    const x = await start(); await reduce(x);
    h.me = walletB; x.rerender(); await settled();
    await reduce(x); expect(h.sent).toEqual([]);
  });
  it("forgotten once the list shows another size, though it shows the old one again later", async () => {
    const x = await start(); await reduce(x);
    for (const size of [4n, 10n]) { h.list = size; await act(async () => { await x.result.current.refresh(); }); await settled(); }
    await reduce(x); expect(h.sent).toEqual([]);
  });
});
