// @vitest-environment happy-dom
/** Ways out of a seat that must not end in a dead button: an ended market, a close asked with nothing left to close, a gain still owed, a close on a Pyth price. */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { parseMarket, parsePortfolio } from "@percolator/lean";
import { SWRConfig } from "swr";

const h = vi.hoisted(() => ({
  acc: { wallet: null as unknown, tokenBalance: 5_000_000_000n as bigint | null },
  seats: [] as unknown[],
  accounts: new Map<string, unknown>(),
  seatRead: null as unknown,
  dex: null as unknown,
  sent: [] as unknown[],
}));

vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanAccount: () => ({ ...h.acc, actions: { busy: null }, refresh: async () => {} }),
  useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }),
}));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: h.acc.wallet, signTransaction: async (t: unknown) => t }) }));
vi.mock("@percolator/lean", async (orig) => {
  const o = await orig<{ companions: { poolOrders: object } }>();
  return { ...o, companions: { ...o.companions, poolOrders: { ...o.companions.poolOrders, findSeats: async () => h.seats } } };
});
// a market whose relay reads Pyth: there is a price account, and no update of ours
vi.mock("@/lib/engine/addons/views/rc", async (orig) => ({ ...(await orig<object>()), feedProofOf: async () => ({ relayCfg: PublicKey.default, feed: PublicKey.default }) }));
vi.mock("@/lib/engine/addons/seat/read", async (orig) => {
  const o = await orig<object>();
  return { ...o, readSeat: async () => h.seatRead };
});

import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { SeatClose, SeatMoney } from "@/components/lean/addons/SeatTicket";
import { ClosedSeats } from "@/components/lean/addons/ClosedSeats";
import { planLeave } from "@/lib/engine/addons/seat/plans";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "../engine/addons/limits-fixture";
import { SLOT, key as coreKey, marketBytes, portfolioBytes } from "../engine/helpers/rewrite-chain";

const U = 1_000_000n;
const k = () => Keypair.generate().publicKey;
const me = k(), at = k(), P = fixtureLimits.market.markPrice;

const item = (o: object = {}) => ({
  address: at, label: "NEET", asset: "NEET", markPrice: P, limitsInput: fixtureLimits,
  limits: { spreadBps: 100n, roomBuy: 1_000n * U, roomSell: 1_000n * U },
  margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n },
  riskCfg: k(), position: null, status: 0,
  funding: { kind: "none" }, trading: { stage: "ready" }, ...o,
}) as unknown as MarketItem;

const seatView = (o: { side?: "long" | "short"; size?: bigint; closeSize?: bigint; asked?: boolean; askTime?: bigint; askSlot?: bigint } = {}) => ({
  address: at,
  slot: 1000n,
  seat: {
    asked: !!o.asked,
    askTime: o.askTime ?? BigInt(Math.floor(Date.now() / 1000)),
    askSlot: o.askSlot ?? 900n, ownSlot: o.askSlot ?? 900n, askQty: 1n << 63n,
    keys: [],
    portfolio: at,
  },
  account: {
    equity: 500n * U,
    capital: 500n * U,
    lockedMargin: 0n,
    positions: o.size ? [{ side: o.side ?? "long", size: o.size, closeSize: o.closeSize ?? o.size, notional: (o.size * P) / U, pnl: 0n }] : [],
  },
});

const desk = (o: object = {}) => ({
  view: seatView(),
  readError: null,
  lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U },
  mayTrade: true, knows: true, myKey: null, busy: null, status: null,
  trade: async () => true,
  enter: async () => true,
  leave: async () => true,
  close: async () => true,
  askClose: async () => true,
  removeKey: async () => true,
  settleClose: async () => true,
  dropClose: async () => true,
  clear: async () => true,
  ...o,
}) as unknown as SeatDesk;

beforeEach(() => {
  h.acc.wallet = me;
  h.acc.tokenBalance = 5_000n * U;
  h.seats = [];
  h.accounts.clear();
  h.sent = [];
  h.seatRead = null;
  h.dex = { quoteMint: k(), vault: k() };
});
afterEach(() => {
  cleanup();
  __forgetTypedForTest();
});

describe("a market that has ended with a position in it", () => {
  it("the ticket offers the way out through Core, and no order", () => {
    const windingDown = item({ status: 1, coreState: { ...fixtureLimits.market, status: 1 } });
    const open = seatView({ side: "long", size: 10n * U, closeSize: 10n * U });
    render(<SeatClose it={windingDown} d={desk({ view: open })} />);
    // Core refuses all trades (fastFill / settleClose) once market.status !== 0; only ClearDeadLeg (planClear) can exit.
    expect(screen.queryByTestId("seat-clear")).not.toBeNull();
    expect(screen.queryByTestId("seat-close")).toBeNull();
  });
});

describe("a close is asked and nothing is left to close", () => {
  it("the money can be taken out", () => {
    const flatAsked = seatView({ asked: true }); // positions = []
    render(
      <div>
        <SeatClose it={item()} d={desk({ view: flatAsked })} />
        <SeatMoney it={item()} d={desk({ view: flatAsked })} />
      </div>,
    );
    const withdrawBtn = screen.getByTestId("seat-withdraw") as HTMLButtonElement;
    const dropBtn = screen.queryByTestId("seat-drop");
    // Either Cancel the close must be reachable, OR Withdraw must be enabled (by auto-dropping the stale ask).
    expect(dropBtn !== null || !withdrawBtn.disabled).toBe(true);
  });

});

/** the account and its market as Core's bytes, read back and refreshed by the SDK's copy of Core */
const leaving = async (o: { asked?: boolean; gain?: bigint; marketHas?: bigint; status?: number; capital?: bigint } = {}) => {
  const program = k(), dex = coreKey("dex"), market = k(), portfolio = k(), pool = { program, cfg: k(), percolator: k(), dex, market, lpPortfolio: k(), rcPda: k() }, gain = o.gain ?? 0n;
  h.seatRead = { address: k(), seat: { asked: !!o.asked, askTime: 100n, askSlot: 100n, ownSlot: 100n, askQty: 1n << 63n, portfolio, keys: [] } };
  const p = parsePortfolio(portfolioBytes({ owner: k(), capital: o.capital ?? 100n * U, legs: gain ? [{ market, marketId: 7n, side: 0, rawBasis: 0n, posPnl: gain, mm: 0n, im: 0n }] : [] }));
  const m = parseMarket(marketBytes({ marketId: 7n, mark: P, status: o.status ?? 0, realizedPool: o.marketHas ?? 0n, totalPosPnl: gain })), snap = { slot: SLOT, markets: new Map([[market.toBase58(), m]]), portfolio: () => p };
  const ctx = { conn: { getAccountInfo: async () => null }, dep: { risk: { program } }, lean: { deployment: { dex, programs: { percolator: pool.percolator } }, client: { snapshot: async () => snap, getDex: async () => h.dex } } } as never;
  const plan = await planLeave({ ctx, pool: pool as never, wallet: me });
  return { ...plan, ops: plan.instructions.flatMap((ix) => (ix.programId.equals(program) ? [ix.data[0]] : ix.programId.equals(pool.percolator) ? [`core ${ix.data[0]}`] : [])) };
};
describe("everything out of a seat without a position", () => {
  const DROP = 17, PAY = 13, CLOSE = 19;
  it("nothing in the way: paid and closed", async () => expect(await leaving()).toMatchObject({ amount: 100n * U, closes: true, ops: [PAY, CLOSE] }));
  it("a close is still asked: it is taken back first, else the program pays nothing (1042)", async () => expect((await leaving({ asked: true })).ops).toEqual([DROP, PAY, CLOSE]));
  it("the market still owes the gain: what is free goes, the account stays (Core closes only an empty one)", async () => {
    const x = await leaving({ gain: 25n * U }); expect(x).toMatchObject({ amount: 100n * U, closes: false }); expect(x.ops).not.toContain(CLOSE);
    await expect(leaving({ gain: 25n * U, capital: 0n })).rejects.toThrow(/still owes you your gain/);
  });
  it("the market can pay it: one press for all", async () => { const x = await leaving({ gain: 25n * U, marketHas: 25n * U }); expect(x).toMatchObject({ amount: 125n * U, closes: true }); expect(x.ops.at(-1)).toBe(CLOSE); });
  it("the market has ended: the gain is claimed, also when nothing else is there", async () => { for (const capital of [100n * U, 0n]) { const x = await leaving({ gain: 25n * U, status: 2, capital }); expect(x.ops[0]).toBe("core 17"); expect(x.closes).toBe(true); expect(x.ops.at(-1)).toBe(CLOSE); } });
});

describe("an asked close can be finished by the wallet once nobody else has filled it", () => {
  // counted in slots, not by this computer's clock: the servers are at slot 1000
  it.each([[29n, false], [61n, false], [62n, true], [100n, true], [10_000n, false]])("asked %s slots ago: finish is offered %s", (age, offered) => {
    render(<SeatClose it={item({ official: true, label: "SOL", asset: "SOL" })} d={desk({ view: seatView({ side: "long", size: U, asked: true, askSlot: 1_000n - age }) })} />);
    expect(screen.queryByTestId("seat-settle") !== null).toBe(offered);
    // nobody has filled it by then: the page does not go on saying that it closes without them
    if (age < 100n) expect(screen.getByTestId("seat-asked").textContent).toMatch(offered ? /nobody has filled it yet\. Finish it yourself now/ : /It fills at the next price/);
  });
});

void PublicKey;
void fireEvent;
