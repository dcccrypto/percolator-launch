// @vitest-environment happy-dom
/**
 * The order box of a market the price servers have only just been asked about: Buy waits for their answer, and a pool they are still picking up is called starting.
 * The lane is the real one over fake sockets; the desk is a stand-in that hands its state on.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: 5_000_000_000n as bigint | null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ ...acc, actions: { busy: null }, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { SeatTicket } from "@/components/lean/addons/SeatTicket";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { Lane, type Socket } from "@/lib/engine/addons/seat/servers";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const U = 1_000_000n, k = () => Keypair.generate().publicKey, me = k(), pool = k(), P = fixtureLimits.market.markPrice;
const item = { address: pool, label: "NEET", asset: "NEET", markPrice: P, limitsInput: fixtureLimits, limits: { spreadBps: 100n, roomBuy: 1_000n * U, roomSell: 1_000n * U }, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, riskCfg: pool, position: null, status: 0, funding: { kind: "none" }, trading: { stage: "ready" } } as unknown as MarketItem;

type Fake = Socket & { sent: string[]; say: (m: object) => void };
const socks: Fake[] = [];
const make = () => { const s = { readyState: 1, onopen: null, onclose: null, onerror: null, onmessage: null as ((e: { data: unknown }) => void) | null, sent: [] as string[], close() {}, send(t: string) { this.sent.push(t); }, say(m: object) { this.onmessage?.({ data: JSON.stringify(m) }); } }; socks.push(s as unknown as Fake); return s as unknown as Socket; };
const open = () => { socks.length = 0; const lane = new Lane(["a", "b", "c"], make); const shut = lane.open({ pool, seat: k(), portfolio: null }); socks.forEach((s) => s.onopen!()); return { lane, shut }; };
const noPool = (i: number) => socks[i]!.say({ t: "no", id: "", code: "pool" });
const ready = (i: number) => socks[i]!.say({ t: "ready", pool: pool.toBase58(), slot: "1000", price: `${P}`, capUsd: "10000000000", minUsd: "5000000" });

const desk = (lane: ReturnType<Lane["state"]>) => ({ view: { address: pool, seat: { asked: false, askTime: 0n, askSlot: 0n, keys: [], portfolio: pool }, account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: [] } }, readError: null, lane, mayTrade: true, knows: true, myKey: null, busy: null, status: null,
  trade: async () => true }) as unknown as SeatDesk;
const button = () => screen.getByTestId("seat-submit") as HTMLButtonElement;
const show = (lane: ReturnType<Lane["state"]>) => { cleanup(); __forgetTypedForTest(); render(<SeatTicket it={item} d={desk(lane)} buys setBuys={() => {}} />); fireEvent.change(screen.getByTestId("seat-money"), { target: { value: "100" } }); };
const stop = () => screen.queryByTestId("seat-stop")?.textContent ?? "";

beforeEach(() => { acc.wallet = me; acc.tokenBalance = 5_000n * U; });
afterEach(() => { cleanup(); __forgetTypedForTest(); });

describe("Buy just after a launch", () => {
  it("is not ready before two price servers have answered for the market", () => {
    const { lane, shut } = open();
    show(lane.state(pool)); expect(button().disabled).toBe(true); expect(button().textContent).toContain("Waiting for the price");
    ready(0); show(lane.state(pool)); expect(button().disabled).toBe(true); expect(button().textContent).toContain("Waiting for a second price server"); expect(stop()).toContain("Only one price server has answered");
    ready(1); show(lane.state(pool)); expect(button().disabled).toBe(false); expect(button().textContent).toMatch(/^Buy \$\d+\.\d\d NEET$/); expect(stop()).toBe("");
    shut();
  });
  it("says starting, not down, while the servers are picking the market up", () => {
    const { lane, shut } = open();
    noPool(0); noPool(1); const s = lane.state(pool); expect([s.away, s.unknown]).toEqual([true, true]);
    show(s); expect(button().disabled).toBe(true); expect(button().textContent).toContain("Starting…"); expect(button().textContent).not.toContain("down"); expect(stop()).toContain("still picking up this market");
    shut();
  });
  it("at a limit of 0 the button does not say that it waits for the price", () => {
    const { lane, shut } = open();
    for (const i of [0, 1]) socks[i]!.say({ t: "ready", pool: pool.toBase58(), slot: "1000", price: `${P}`, capUsd: "0", minUsd: "5000000" });
    show(lane.state(pool)); expect(button().disabled).toBe(true); expect(button().textContent).toContain("No room right now"); expect(stop()).toContain("limit is 0");
    shut();
  });
  it("servers that are really gone are still called down", () => {
    vi.useFakeTimers();
    try {
      const { lane, shut } = open(); socks[0]!.onclose!(); socks[1]!.onclose!(); vi.setSystemTime(Date.now() + 4_000);
      const s = lane.state(pool); expect(s.away).toBe(true); show(s); expect(button().textContent).toContain("Fast trading is down"); shut();
    } finally { vi.useRealTimers(); }
  });
});

describe("each case has its own word on the button", () => {
  /** a page that stands before the wallet's seat was read (first look): the market says so, and the desk has no view yet */
  const unread = () => { const { lane, shut } = open(); noPool(0); noPool(1); cleanup(); __forgetTypedForTest(); render(<SeatTicket it={{ ...item, walletUnknown: true } as MarketItem} d={{ ...desk(lane.state(pool)), view: undefined } as unknown as SeatDesk} buys setBuys={() => {}} />); fireEvent.change(screen.getByTestId("seat-money"), { target: { value: "100" } }); return shut; };
  it("the wallet is still being read: it says that, with no sentence about the servers; after 3 s the servers' word stands", () => {
    vi.useFakeTimers();
    try {
      const shut = unread(); expect(button().disabled).toBe(true); expect(button().textContent).toContain("Reading your wallet"); expect(stop()).toBe("");
      act(() => { vi.advanceTimersByTime(3_000); }); expect(button().disabled).toBe(true); expect(button().textContent).toContain("Starting…"); expect(stop()).toContain("still picking up this market");
      shut();
    } finally { vi.useRealTimers(); }
  });
});
