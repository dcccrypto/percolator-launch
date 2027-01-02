// @vitest-environment happy-dom
/** A seat's desk never reads as ready for an order before the price servers' line has been looked at: not in its first drawing either. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";

const h = vi.hoisted(() => ({ wallet: null as unknown, lane: null as unknown }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: h.wallet }) }));
vi.mock("@/lib/engine/addons/seat/read", async (o) => ({ ...(await o<object>()), readPool: () => new Promise(() => {}), readSeatView: () => new Promise(() => {}) }));
vi.mock("@/lib/engine/addons/seat/servers", async (o) => ({ ...(await o<object>()), laneFor: () => h.lane }));
import { useSeat } from "@/hooks/lean/addons/useSeat";

const k = () => Keypair.generate().publicKey, wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;
afterEach(() => cleanup());

describe("the first drawing of a seat's desk", () => {
  const ctx = { conn: {}, dep: { risk: { program: k() }, orderServers: ["ws://first"] } } as never, it0 = { riskCfg: k(), bySeat: true } as never;
  const drawings = (wallet: unknown) => {
    h.wallet = wallet; h.lane = { state: () => ({ alive: 3, away: false, slot: 1n, prices: [1n, 1n], capUsd: 1n, minUsd: 1n }), subscribe: () => () => {}, open: () => () => {} };
    const seen: (boolean | undefined)[] = []; renderHook(() => { const d = useSeat(ctx, it0, async () => {}); seen.push(d.lane.quiet); return d; }, { wrapper: wrap }); return seen;
  };
  it("with a wallet it waits for the servers, and then says what they said", () => { const seen = drawings(k()); expect(seen[0]).toBe(true); expect(seen.at(-1)).toBeUndefined(); });
  it("without a wallet nothing is waited for", () => { expect(drawings(null).every((q) => q === undefined)).toBe(true); });
});
