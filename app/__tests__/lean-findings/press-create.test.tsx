// @vitest-environment happy-dom
/** A press belongs to what was on the screen: finishing one launch while another token is picked, a close that first needs a key, the liquidity a finish puts in. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";

const h = vi.hoisted(() => ({
  wallet: {} as { publicKey?: PublicKey; signTransaction?: (t: unknown) => Promise<unknown>; signAllTransactions?: (t: unknown) => Promise<unknown> },
  flowCalls: [] as { deps: { press: { changed: () => string | null; check: () => void } }; args: { mint: string; symbol: string; choices: { lpAmount: bigint } } }[],
  unfinished: [] as unknown[],
  // For H-6 (useSeat)
  seatReadView: null as unknown,
  planEnterCalled: 0,
  runPlanChecks: [] as (string | null)[],
  signedPrompts: 0,
  gateFreshSeat: false,
  resolveFreshSeat: null as (() => void) | null,
}));

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => h.wallet }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
vi.mock("@/lib/engine/addons/views/enable", async (o) => ({ ...(await o<object>()), readEnableChain: async () => null }));
vi.mock("@/lib/engine/addons/token-launch", async (o) => ({
  ...(await o<object>()),
  unfinishedHere: async () => h.unfinished,
  launchTokenFlow: async (deps: { press: { changed: () => string | null; check: () => void } }, args: { mint: string; symbol: string; choices: { lpAmount: bigint } }) => {
    h.flowCalls.push({ deps, args });
    await new Promise(() => {}); // stays in-flight (e.g. awaiting waitForPrice / openPlan)
  },
}));
vi.mock("@/lib/engine/addons/seat/read", async (o) => ({
  ...(await o<object>()),
  readPool: async (_ctx: unknown, cfg: PublicKey) => ({ program: cfg, cfg, percolator: cfg, dex: cfg, market: cfg, lpPortfolio: cfg, rcPda: cfg }),
  readSeatView: async () => {
    if (h.gateFreshSeat) {
      h.gateFreshSeat = false;
      await new Promise<void>((res) => { h.resolveFreshSeat = res; });
    }
    return h.seatReadView;
  },
  keyWorks: () => false,
}));
vi.mock("@/lib/engine/addons/seat/plans", async (o) => ({
  ...(await o<object>()),
  planEnter: async () => {
    h.planEnterCalled++;
    return { label: "allow this browser", instructions: [], signers: [], portfolio: Keypair.generate().publicKey };
  },
}));
vi.mock("@/lib/engine/addons/seat/keys", async (o) => ({
  ...(await o<object>()),
  browserKeyStore: () => ({
    get: async () => null,
    make: async () => ({ publicKey: Keypair.generate().publicKey, kept: true, sign: async () => new Uint8Array(64) }),
    put: async () => {},
    drop: async () => {},
  }),
}));
vi.mock("@/lib/engine/addons/context", async (o) => ({
  ...(await o<object>()),
  runPlan: async (deps: { press: { changed: () => string | null; check: () => void } }, _label: string, plan: () => Promise<unknown>) => {
    h.runPlanChecks.push(deps.press.changed());
    deps.press.check(); // Throws PressChanged if bound press detects navigation/market change
    const p = await plan();
    h.signedPrompts++; // Simulates opening the wallet approval prompt
    return { plan: p, signature: "SIG" };
  },
}));
vi.mock("@/lib/engine/addons/seat/flow", async (o) => ({
  ...(await o<object>()),
  seatOrder: async () => ({ kind: "refused", why: "price", text: "stopped" }),
}));
vi.mock("@/lib/engine/order-servers", () => ({ orderServersOf: () => ["ws://a", "ws://b", "ws://c"] }));
vi.mock("@/lib/engine/addons/seat/servers", async (o) => ({
  ...(await o<object>()),
  laneFor: () => ({
    open: () => () => {},
    subscribe: () => () => {},
    slot: () => 1000n,
    state: () => ({ alive: 3, away: false, slot: 1000n, prices: [100_000_000n, 100_000_000n, 100_000_000n], capUsd: 10_000_000_000n, minUsd: 5_000_000n }),
  }),
}));

import { LaunchTokenPanel } from "@/components/lean/addons/LaunchTokenPanel";
import { useSeat } from "@/hooks/lean/addons/useSeat";
import { U } from "@/lib/engine/addons/token-launch";
import { resetFeedCache } from "@/lib/feeds/client";

const key = () => Keypair.generate().publicKey;
const me = key(), mintA = key().toBase58(), mintB = key().toBase58();
const ctx = { conn: { getSignatureStatus: async () => ({ value: { slot: 1000 } }) }, dep: { launcher: {}, pushFeed: {}, risk: { program: key() }, orderServers: ["ws://a", "ws://b", "ws://c"] } } as never;

const tokenRes = (mint: string, symbol: string) => ({
  mint, symbol, name: `${symbol} coin`, icon: null, decimals: 6, priceUsd: 1,
  liquidityUsd: 80_000, holders: 500, topHoldersPct: 20, pools: ["Raydium SOL"], ageHours: 100,
  check: { status: "ok", tier: "thin", flags: [], reasons: [] },
});

const json = (x: object) => new Response(JSON.stringify(x), { status: 200 });
const api = vi.fn(async (url: string, init?: RequestInit) => {
  if (url.startsWith("/api/lean/tokens")) return json({ results: [tokenRes(mintB, "TOKB")] });
  if (init?.method === "POST") return json({ status: "exists", feed: key().toBase58(), mint: mintB, symbol: "TOKB", displaySymbol: "TOKB", unitExp: -6, tier: "thin", flags: [], oiCapUsd: 5_000, spreadBps: 200, priceUsd: 1 });
  return json({ program: "p", set: "s", feeds: [] });
});

beforeEach(() => {
  resetFeedCache();
  h.flowCalls = [];
  h.unfinished = [];
  h.planEnterCalled = 0;
  h.runPlanChecks = [];
  h.signedPrompts = 0;
  h.gateFreshSeat = false;
  h.resolveFreshSeat = null;
  h.wallet = { publicKey: me, signTransaction: async (t) => t, signAllTransactions: async (t) => t };
  window.history.replaceState(null, "", "/create");
  vi.stubGlobal("fetch", api);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("Finish launch on Token A + picking Token B does not trip press guard", () => {
  it("picking Token B while Finish launch for Token A is in-flight must either be blocked OR trip press.changed() so Token A cannot prompt the wallet", async () => {
    const rec = key().toBase58(), mkt = key().toBase58();
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <LaunchTokenPanel
          ctx={ctx}
          usdcBalance={5_000n * U}
          unopened={[{ record: rec, market: mkt, mint: mintA, symbol: "TOKA" }]}
        />
      </SWRConfig>,
    );

    // Click "Finish launch" for Token A while no token is selected on screen
    fireEvent.click(screen.getByTestId("launch-finish"));
    expect(h.flowCalls).toHaveLength(1);
    expect(h.flowCalls[0]!.args.mint).toBe(mintA);

    // While Token A's launch is in-flight, user searches and picks Token B in TokenPicker (which stays mounted!)
    const searchInput = screen.queryByTestId("token-search");
    if (searchInput) {
      fireEvent.change(searchInput, { target: { value: "tokb" } });
      await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
      fireEvent.click(screen.getByTestId(`token-pick-${mintB}`));
      await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
      // Screen now shows Token B and URL is ?mint=<mintB>, yet Token A's bound press must detect the change!
      expect(screen.getByTestId("launch-token").textContent).toContain("TOKB");
      expect(h.flowCalls[0]!.deps.press.changed()).not.toBeNull();
    } else {
      // Alternatively, TokenPicker should have been hidden/disabled while T.busy is true.
      expect(searchInput).toBeNull();
    }
  });
});

describe("useSeat.close with mayTrade=false uses follows=true, prompting SetKey for Market A after switching to Market B", () => {
  it("navigating to Market B while useSeat.close awaits freshSeat must cancel Market A's SetKey wallet prompt", async () => {
    const mktA = key(), cfgA = key(), mktB = key(), cfgB = key(), seatAddr = key(), portAddr = key();
    window.history.replaceState(null, "", `/trade/${mktA.toBase58()}`);
    const mkItem = (address: PublicKey, riskCfg: PublicKey) => ({
      address, riskCfg, bySeat: true as const, asset: "BONK", markPrice: 100_000_000n,
      seat: {
        address: seatAddr, slot: 1000n,
        seat: { asked: false, askTime: 0n, askSlot: 0n, keys: [], portfolio: portAddr, seq: 1n },
        account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: [{ side: "long" as const, size: 1n * U, notional: 100n * U, pnl: 0n }] },
      },
    });
    h.seatReadView = mkItem(mktA, cfgA).seat;
    const wrapper = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{children}</SWRConfig>;

    const { result, rerender } = renderHook(
      ({ it }: { it: ReturnType<typeof mkItem> }) => useSeat(ctx, it as never, async () => {}),
      { wrapper, initialProps: { it: mkItem(mktA, cfgA) } },
    );
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(result.current.mayTrade).toBe(false);

    // User clicks Close on Market A while this browser has no trading key (mayTrade === false)
    h.gateFreshSeat = true;
    let closePromise: Promise<boolean>;
    act(() => { closePromise = result.current.close(100_000_000n, 100); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });

    // Before freshSeat resolves, user navigates away to Market B!
    window.history.replaceState(null, "", `/trade/${mktB.toBase58()}`);
    rerender({ it: mkItem(mktB, cfgB) });

    // Now freshSeat resolves — useSeat.close should NOT open a SetKey wallet prompt for Market A
    await act(async () => {
      h.resolveFreshSeat?.();
      await closePromise!;
    });

    // Must NOT have opened a SetKey wallet prompt (planEnter) for Market A while user is on Market B!
    expect(h.signedPrompts).toBe(0);
  });
});

describe("cross-device Finish launch hardcodes $1,000 LP with no input", () => {
  it("wallet with $500 USDC finishing a cross-device launch must not be forced into a $1,000 LP deposit without an input", () => {
    const rec = key().toBase58(), mkt = key().toBase58();
    render(
      <SWRConfig value={{ provider: () => new Map() }}>
        <LaunchTokenPanel
          ctx={ctx}
          usdcBalance={500n * U}
          unopened={[{ record: rec, market: mkt, mint: mintA, symbol: "TOKA" }]}
        />
      </SWRConfig>,
    );
    // There is no LP amount input on screen, and clicking Finish launch submits $1,000 (exceeding the wallet's $500 balance!)
    const lpInput = screen.queryByTestId("launch-lp");
    fireEvent.click(screen.getByTestId("launch-finish"));
    const sentLp = h.flowCalls[0]?.args.choices.lpAmount ?? 0n;
    expect(lpInput !== null || sentLp <= 500n * U).toBe(true);
  });
});
