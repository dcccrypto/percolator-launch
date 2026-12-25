// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";

const mocks = vi.hoisted(() => ({
  wallet: null as any,
  leftByWallet: new Map<string, any[]>(),
  signCalls: 0,
  held: 10_000_000n,
  capturedPress: null as any,
  planOfStep: vi.fn(),
}));

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => mocks.wallet }));
vi.mock("@/lib/engine/addons/my-money", async (o) => ({
  ...(await o<object>()),
  readLeft: async (_ctx: any, w: PublicKey) => ({ left: mocks.leftByWallet.get(w.toBase58()) ?? [], unread: 0 }),
  poolsElsewhere: async () => [],
}));
vi.mock("@/lib/engine/addons/seat/plans", async (o) => {
  const orig = await o<any>();
  return {
    ...orig,
    planOf: new Proxy(orig.planOf, {
      get: (_t, prop) => (...a: unknown[]) => mocks.planOfStep(String(prop), ...a),
    }),
  };
});
vi.mock("@/lib/engine/addons/in-dex", () => ({ inDexOf: (c: unknown) => c }));
vi.mock("@/lib/engine/addons/seat/read", async (o) => ({ ...(await o<object>()), readSeatView: async () => ({ account: { positions: [{ side: "long", size: mocks.held }] } }) }));
vi.mock("@/lib/engine/addons/context", async (o) => ({
  ...(await o<object>()),
  runPlan: async (d: any, _l: string, planFn: () => Promise<any>) => {
    mocks.capturedPress = d.press;
    const plan = await planFn();
    await d.wallet.signTransaction({});
    return { signature: "sig", plan };
  },
}));

import { ClosedSeats } from "@/components/lean/addons/ClosedSeats";

const k = () => Keypair.generate().publicKey;
const U = 1_000_000n;

describe("F14: ClosedSeats omits press.held on close/end and leaks Wallet A's said banner onto Wallet B", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.signCalls = 0;
    mocks.capturedPress = null;
    mocks.leftByWallet.clear();
    mocks.planOfStep.mockResolvedValue({ label: "action", signers: [], instructions: [] });
  });
  afterEach(() => cleanup());

  it("control: switching wallet while ClosedSeats plan is in flight blocks signTransaction via usePress", async () => {
    const wA = k(), wB = k(), mkt = k(), cfg = k(), seatAddr = k();
    mocks.wallet = { publicKey: wA, signTransaction: vi.fn(async (t: any) => { mocks.signCalls++; return t; }) };
    mocks.leftByWallet.set(wA.toBase58(), [{
      address: seatAddr,
      pool: { program: k(), cfg, percolator: k(), dex: k(), market: mkt, lpPortfolio: k(), rcPda: k() },
      worth: 500n * U,
      position: { side: "long", notional: 1_000n * U, closeSize: 10n * U },
      held: 10n * U,
      steps: ["close"],
      wait: null,
    }]);
    let releasePlan!: () => void;
    mocks.planOfStep.mockImplementationOnce(() => new Promise((r) => { releasePlan = () => r({ label: "ask", signers: [], instructions: [] }); }));

    const ctx = { dep: { risk: { program: k() } }, conn: {}, lean: {} } as any;
    const { rerender } = render(<SWRConfig value={{ provider: () => new Map() }}><ClosedSeats ctx={ctx} wallet={wA} items={[]} /></SWRConfig>);
    await waitFor(() => expect(screen.getByTestId("closed-seat-close")).toBeTruthy());
    fireEvent.click(screen.getByTestId("closed-seat-close"));
    await waitFor(() => expect(releasePlan).toBeTypeOf("function"));

    mocks.wallet = { publicKey: wB, signTransaction: vi.fn(async (t: any) => { mocks.signCalls++; return t; }) };
    rerender(<SWRConfig value={{ provider: () => new Map() }}><ClosedSeats ctx={ctx} wallet={wB} items={[]} /></SWRConfig>);
    releasePlan();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByTestId("closed-seats-said")).toBeNull(); // the word is for the one who pressed
    mocks.wallet = { publicKey: wA, signTransaction: vi.fn(async (t: any) => { mocks.signCalls++; return t; }) };
    rerender(<SWRConfig value={{ provider: () => new Map() }}><ClosedSeats ctx={ctx} wallet={wA} items={[]} /></SWRConfig>);
    await waitFor(() => expect(screen.getByTestId("closed-seats-said").textContent).toContain("switched wallets"));
    expect(mocks.signCalls).toBe(0);
  });

  it("repro 1: ClosedSeats passes held=undefined to bind() on Close position, so press.holds is disabled even when position is shown", async () => {
    const wA = k(), mkt = k(), cfg = k(), seatAddr = k();
    mocks.wallet = { publicKey: wA, signTransaction: vi.fn(async (t: any) => { mocks.signCalls++; return t; }) };
    mocks.leftByWallet.set(wA.toBase58(), [{
      address: seatAddr,
      pool: { program: k(), cfg, percolator: k(), dex: k(), market: mkt, lpPortfolio: k(), rcPda: k() },
      worth: 500n * U,
      position: { side: "long", notional: 1_000n * U, closeSize: 10n * U },
      held: 10n * U,
      steps: ["close"],
      wait: null,
    }]);
    const ctx = { dep: { risk: { program: k() } }, conn: {}, lean: {} } as any;
    render(<SWRConfig value={{ provider: () => new Map() }}><ClosedSeats ctx={ctx} wallet={wA} items={[]} /></SWRConfig>);
    await waitFor(() => expect(screen.getByTestId("closed-seat-close")).toBeTruthy());
    fireEvent.click(screen.getByTestId("closed-seat-close"));
    await waitFor(() => expect(mocks.signCalls).toBe(1));

    // Expected: like useSeat.ts:206, ClosedSeats should bind the shown signed position size into press.held!
    expect(mocks.capturedPress?.held).toBe(10n * U);
    // another device has turned it round since: nothing is signed
    mocks.held = -10n * U;
    fireEvent.click(screen.getByTestId("closed-seat-close"));
    await waitFor(() => expect(screen.getByTestId("closed-seats-said").textContent).toContain("changed after you pressed"));
    expect(mocks.signCalls).toBe(1); mocks.held = 10n * U;
  });

  it("repro 2: after Wallet A withdraws in ClosedSeats, switching to Wallet B (which has 0 closed seats) keeps panel open with Wallet A's 'Withdrawn to your wallet.' banner", async () => {
    const wA = k(), wB = k(), mkt = k(), cfg = k(), seatAddr = k();
    mocks.wallet = { publicKey: wA, signTransaction: vi.fn(async (t: any) => { mocks.signCalls++; return t; }) };
    mocks.leftByWallet.set(wA.toBase58(), [{
      address: seatAddr,
      pool: { program: k(), cfg, percolator: k(), dex: k(), market: mkt, lpPortfolio: k(), rcPda: k() },
      worth: 500n * U,
      position: null,
      steps: ["take"],
      wait: null,
    }]);
    // Wallet B has NO closed seats at all.
    mocks.leftByWallet.set(wB.toBase58(), []);

    const ctx = { dep: { risk: { program: k() } }, conn: {}, lean: {} } as any;
    const { rerender } = render(<SWRConfig value={{ provider: () => new Map() }}><ClosedSeats ctx={ctx} wallet={wA} items={[]} /></SWRConfig>);
    await waitFor(() => expect(screen.getByTestId("closed-seat-take")).toBeTruthy());
    fireEvent.click(screen.getByTestId("closed-seat-take"));
    await waitFor(() => expect(screen.getByTestId("closed-seats-said").textContent).toContain("Withdrawn to your wallet."));

    // Switch to Wallet B
    mocks.wallet = { publicKey: wB, signTransaction: vi.fn(async (t: any) => t) };
    rerender(<SWRConfig value={{ provider: () => new Map() }}><ClosedSeats ctx={ctx} wallet={wB} items={[]} /></SWRConfig>);
    await waitFor(() => expect(screen.queryByTestId("closed-seat")).toBeNull());

    // Expected: Wallet B must NOT see Wallet A's "Withdrawn to your wallet." banner (nor an empty ClosedSeats panel kept alive by !said)!
    expect(screen.queryByTestId("closed-seats-said")).toBeNull();
  });
});
