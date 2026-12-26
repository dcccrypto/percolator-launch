// @vitest-environment happy-dom
/**
 * Persona 5: Person returning after a week with an expired 7-day browser trading key.
 * When `lane.slot()` is still null (servers connecting / flaky wifi), `useSeat` passes `0n` into `keyWorks()`,
 * ignoring the chain's own `view.slot` and falsely treating the expired key as valid (`mayTrade = true`),
 * skipping `SetKey` and sending an order signed with an expired key.
 */
import { fixtureLimits as TERMS } from "@/__tests__/engine/addons/limits-fixture"; // cheap terms, read: an order that opens may go out
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, waitFor, cleanup } from "@testing-library/react";
import { SWRConfig } from "swr";
import { Keypair, PublicKey } from "@solana/web3.js";
import type { ReactNode } from "react";

const h = vi.hoisted(() => ({
  laneSlot: null as bigint | null,
  seatView: null as unknown,
  tradeKey: null as unknown,
  planEnterCalls: 0,
  seatOrderCalls: 0,
}));

vi.mock("@/hooks/useWalletCompat", () => ({
  useWalletCompat: () => ({
    publicKey: wallet,
    signTransaction: async <T,>(tx: T) => tx,
    signAndSendTransaction: undefined,
  }),
}));

vi.mock("@/lib/engine/addons/seat/keys", () => ({
  browserKeys: () => ({
    get: async () => h.tradeKey,
    make: async () => h.tradeKey,
    put: async () => {},
    drop: async () => {},
  }),
}));

vi.mock("@/lib/engine/addons/seat/read", async (orig) => {
  const actual = await orig<typeof import("@/lib/engine/addons/seat/read")>();
  return {
    ...actual,
    readPool: async () => ({ pool: fakePool, cfg: {} }),
    readSeatView: async () => h.seatView,
  };
});

vi.mock("@/lib/engine/addons/seat/servers", async (orig) => {
  const actual = await orig<typeof import("@/lib/engine/addons/seat/servers")>();
  return {
    ...actual,
    laneFor: () => ({
      subscribe: () => () => {},
      open: () => () => {},
      slot: () => h.laneSlot,
      state: () => ({ alive: 2, away: false, slot: h.laneSlot, prices: [100_000_000n, 100_000_000n], capUsd: 10_000_000_000n, minUsd: 1_000_000n }),
    }),
  };
});

vi.mock("@/lib/engine/addons/seat/plans", async (orig) => {
  const actual = await orig<typeof import("@/lib/engine/addons/seat/plans")>();
  return {
    ...actual,
    planEnter: async () => { h.planEnterCalls++; return { label: "allow", instructions: [], signers: [], portfolio: Keypair.generate().publicKey }; },
  };
});

vi.mock("@/lib/engine/addons/context", async (orig) => {
  const actual = await orig<typeof import("@/lib/engine/addons/context")>();
  return {
    ...actual,
    runPlan: async (_d: unknown, _l: string, plan: () => Promise<unknown>) => { const p = await plan(); return { plan: p, signature: "sig-enter" }; },
  };
});

vi.mock("@/lib/engine/addons/seat/flow", async (orig) => {
  const actual = await orig<typeof import("@/lib/engine/addons/seat/flow")>();
  return {
    ...actual,
    seatOrder: async () => { h.seatOrderCalls++; return { kind: "refused", why: "1043", text: "Key expired" }; },
  };
});

import { useSeat } from "@/hooks/lean/addons/useSeat";

const wallet = Keypair.generate().publicKey;
const riskProg = Keypair.generate().publicKey;
const coreProg = Keypair.generate().publicKey;
const dex = Keypair.generate().publicKey;
let cfg = Keypair.generate().publicKey;
const market = Keypair.generate().publicKey;
const portfolio = Keypair.generate().publicKey;
const lpPortfolio = Keypair.generate().publicKey;
const rcPda = Keypair.generate().publicKey;
let fakePool = { program: riskProg, cfg, percolator: coreProg, dex, market, lpPortfolio, rcPda };

const ctx = {
  conn: { getSignatureStatus: async () => ({ value: { slot: 102_000_000 } }) },
  dep: { risk: { program: riskProg }, orderServers: ["ws://127.0.0.1:26162"] },
  lean: { deployment: { programs: { percolator: coreProg }, dex } },
} as never;

const wrapper = ({ children }: { children: ReactNode }) => (
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>
);

beforeEach(() => {
  cfg = Keypair.generate().publicKey;
  fakePool = { program: riskProg, cfg, percolator: coreProg, dex, market, lpPortfolio, rcPda };
  h.laneSlot = null;
  h.planEnterCalls = 0;
  h.seatOrderCalls = 0;
  const kp = Keypair.generate();
  h.tradeKey = { publicKey: kp.publicKey, sign: async () => new Uint8Array(64) };
  // Key expired at slot 100_000_000, while the chain is ALREADY at slot 102_000_000 (1 week later)
  h.seatView = {
    address: Keypair.generate().publicKey,
    slot: 102_000_000n,
    seat: {
      wallet,
      asked: false, askTime: 0n, askSlot: 0n, forced: false, askQty: 0n, seq: 1n, portfolio,
      keys: [{ place: 0, key: kp.publicKey, end: 100_000_000n }],
    },
    account: { equity: 100_000_000n, capital: 100_000_000n, lockedMargin: 0n, positions: [] },
  };
});

afterEach(() => { cleanup(); });

describe("P5: returning user with expired 7-day key", () => {
  it("REPRO: with chain slot 102M > key.end 100M and lane.slot null, mayTrade must be false so expired key is renewed instead of sent", async () => {
    h.laneSlot = null;
    const { result } = renderHook(
      () => useSeat(ctx, { riskCfg: cfg, bySeat: true, limitsInput: TERMS, seat: h.seatView as never, asset: "BONK" }, async () => {}),
      { wrapper },
    );
    await waitFor(() => expect(result.current.knows).toBe(true));
    // Expected: expired key (end=100M < view.slot=102M) must NOT be treated as usable (`mayTrade === false`)
    expect(result.current.mayTrade).toBe(false);
  });

  it("CONTROL: when lane.slot reports 102M, mayTrade is correctly false for the same expired key", async () => {
    h.laneSlot = 102_000_000n;
    const { result } = renderHook(
      () => useSeat(ctx, { riskCfg: cfg, bySeat: true, limitsInput: TERMS, seat: h.seatView as never, asset: "BONK" }, async () => {}),
      { wrapper },
    );
    await waitFor(() => expect(result.current.knows).toBe(true));
    expect(result.current.mayTrade).toBe(false);
  });

  it("REPRO (pay path): even when trade() is called with first={amount:0n} to renew an expired key, pay() skips SetKey when lane.slot is null", async () => {
    h.laneSlot = null;
    const { result } = renderHook(
      () => useSeat(ctx, { riskCfg: cfg, bySeat: true, limitsInput: TERMS, seat: h.seatView as never, asset: "BONK" }, async () => {}),
      { wrapper },
    );
    await waitFor(() => expect(result.current.knows).toBe(true));
    await act(async () => {
      await result.current.trade({ buys: true, qty: 1_000_000n, worst: 110_000_000n, reduceOnly: false }, { amount: 0n });
    });
    // Expected: planEnter (SetKey) MUST be called to renew the expired key before sending seatOrder
    expect(h.planEnterCalls).toBe(1);
  });
});
