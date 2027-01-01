// @vitest-environment happy-dom
/** The ticket's "and about X SOL" for a wallet with no seat yet is reckoned from the node's rent (useSeat's `rentPerByte`). A wallet that has a seat does not ask. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { Keypair } from "@solana/web3.js";
import { MARKET_SIZE } from "@percolator/lean";

const S = vi.hoisted(() => ({ wallet: null as unknown, seat: null as unknown }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: S.wallet, signTransaction: async (x: unknown) => x }) }));
vi.mock("@/lib/engine/addons/seat/keys", () => ({ browserKeys: () => ({ get: async () => null, make: async () => null, put: async () => {}, drop: async () => {} }) }));
vi.mock("@/lib/engine/addons/seat/read", async (o) => ({ ...(await o() as object), readPool: async () => ({ pool: { cfg: K.cfg, program: K.program, percolator: K.program, market: K.market } }), readSeatView: async () => S.seat }));
vi.mock("@/lib/engine/addons/seat/servers", async (o) => ({ ...(await o() as object), laneFor: () => ({ state: () => ({ alive: 3, away: false, slot: 1000n, prices: [1n, 1n, 1n], capUsd: null, minUsd: null }), subscribe: () => () => {}, open: () => () => {}, slot: () => 1000n }) }));
const k = () => Keypair.generate().publicKey;
const K = { cfg: k(), program: k(), market: k(), at: k() };
import { useSeat } from "@/hooks/lean/addons/useSeat";
import { resetRentCache } from "@/lib/engine/rent";

/** lamports a byte, inside what the app believes of a node and unlike the app's own figure */
const PER_BYTE = 3_000;
const desk = (asked: () => Promise<number>) => {
  const ctx = { dep: { risk: { program: K.program }, orderServers: ["ws://a", "ws://b", "ws://c"] }, conn: { getSlot: async () => 1000, getMinimumBalanceForRentExemption: asked }, lean: {} } as never;
  return renderHook(() => useSeat(ctx, { riskCfg: K.cfg, bySeat: true, seat: undefined } as never, async () => {}), { wrapper: ({ children }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig> });
};

beforeEach(() => { resetRentCache(); S.wallet = k(); });
afterEach(() => { cleanup(); });

describe("the rent that a first order pays", () => {
  it("with no seat yet, it is the node's", async () => {
    S.seat = null;
    const asked = vi.fn(async () => (MARKET_SIZE + 128) * PER_BYTE), r = desk(asked);
    await waitFor(() => { expect(r.result.current.rentPerByte).toBe(PER_BYTE); });
    expect(asked).toHaveBeenCalledWith(MARKET_SIZE);
  });
  it("with a seat there, the node is not asked", async () => {
    S.seat = { address: K.at, slot: 5n, at: Date.now(), seat: { wallet: S.wallet, seq: 1n, asked: false, portfolio: k(), keys: [] }, account: { positions: [{ side: "long", size: 5_000_000n, notional: 5_000_000n }] } };
    const asked = vi.fn(async () => (MARKET_SIZE + 128) * PER_BYTE), r = desk(asked);
    await waitFor(() => { expect(r.result.current.view).toBeTruthy(); });
    expect(asked).not.toHaveBeenCalled(); expect(r.result.current.rentPerByte).toBeUndefined();
  });
});
