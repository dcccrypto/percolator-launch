// @vitest-environment happy-dom
/** aw9-app-money-1226: every button with which the wallet asks for a close stands beside the limit that it signs. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
const way = vi.hoisted(() => ({ is: null as unknown }));
vi.mock("@/lib/engine/addons/seat/way-out", async (o) => { const x = await o<{ waysHere: (...a: unknown[]) => unknown }>(); return { ...x, waysHere: (...a: unknown[]) => way.is ?? x.waysHere(...a) }; });
const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: 5_000_000_000n as bigint | null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ ...acc, actions: { busy: null }, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
import { type Settle } from "@/hooks/lean/useTypedAmount";
import { __forgetSaidForTest } from "@/components/lean/addons/seat-ticket/aim";
import { SeatClose } from "@/components/lean/addons/SeatTicket";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { tokenLimitText, tokensPer } from "@/lib/engine/per-token";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const U = 1_000_000n, k = () => Keypair.generate().publicKey, me = k(), at = k(), P = fixtureLimits.market.markPrice;
const item = (o: object = {}) => ({ address: at, label: "NEET", asset: "NEET", markPrice: P, limitsInput: fixtureLimits, limits: { spreadBps: 100n, roomBuy: 1_000n * U, roomSell: 1_000n * U }, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, riskCfg: k(), position: null, status: 0,
  funding: { kind: "none" }, trading: { stage: "ready" }, ...o }) as unknown as MarketItem;
type Sent = { w: Parameters<SeatDesk["trade"]>[0]; first?: Parameters<SeatDesk["trade"]>[1]; done?: Settle };
let sent: Sent[], money: { what: string; amount?: bigint; done?: Settle }[], closed: unknown[][];
const seat = (o: { side?: "long" | "short"; size?: bigint; asked?: boolean } = {}) => ({ address: at, seat: { asked: !!o.asked, askTime: BigInt(Math.floor(Date.now() / 1000)), askSlot: 990n, ownSlot: 990n, askQty: 1n << 63n, keys: [], portfolio: at }, account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: o.size ? [{ side: o.side ?? "long", size: o.size, notional: (o.size * P) / U, pnl: 0n }] : [] } });
const desk = (o: object = {}) => ({ view: seat(), readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U }, mayTrade: true, knows: true, myKey: null, busy: null, status: null,
  trade: async (w: Sent["w"], first: Sent["first"], done: Settle) => { sent.push({ w, first, done }); return true; }, enter: async (amount: bigint, _: boolean, done: Settle) => { money.push({ what: "in", amount, done }); return true; }, leave: async (amount: bigint | undefined, done: Settle) => { money.push({ what: "out", amount, done }); return true; },
  close: async (...a: unknown[]) => { closed.push(a); return true; }, askClose: async () => { closed.push(["ask"]); return true; }, removeKey: async () => true, settleClose: async () => true, dropClose: async () => true, clear: async () => { closed.push(["clear"]); return true; }, ...o }) as unknown as SeatDesk;

let signed: unknown[] = [];
beforeEach(() => { signed = []; sent = []; money = []; closed = []; }); afterEach(() => { cleanup(); __forgetSaidForTest(); });
const d = (view: unknown, o: object = {}) => desk({ view, askClose: async (worst: unknown) => { signed.push(worst); return true; }, ...o });
/** the token's own price is 20% behind or ahead of the market's */
const apart = (bps: bigint) => item({ tokenPrice: { price: (P * bps) / 10_000n, ageSlots: 3n, capUsd: 10_000n * U } });
const asked = (age: bigint, o: object = {}) => { const v = seat({ side: "long", size: U, asked: true }); return { ...v, seat: { ...v.seat, askSlot: 1000n - age, ownSlot: 1000n - age, ...o } }; };
it.each([
  ["the servers did not close it", () => d(seat({ side: "long", size: U }), { stuck: true }), "seat-ask-close"],
  ["the servers are away", () => d(seat({ side: "long", size: U }), { byWallet: true }), "seat-ask-close"],
  ["the ask ran out", () => d(asked(200n)), "seat-ask-again"],
  ["the pool closes a part", () => d(asked(5n, { forced: true, askQty: 0n })), "seat-ask-all"],
] as const)("a long, %s: 10%% under the lower of the two prices, on the page and in the wallet", (_, on, button) => {
  const it0 = apart(8_000n), limit = ((P * 8_000n) / 10_000n) * 9n / 10n; render(<SeatClose it={it0} d={on()} />);
  expect(screen.getAllByTestId("seat-ask-worst")).toHaveLength(1); expect(screen.getByTestId("seat-ask-worst").textContent).toBe(`Never below ${tokenLimitText(limit, false, tokensPer(it0))}. If the next price is past that, nothing is closed.`);
  fireEvent.click(screen.getByTestId(button)); expect(signed).toEqual([limit]);
});
it("a short: 10% above the higher one", () => {
  const it0 = apart(12_000n); render(<SeatClose it={it0} d={d(seat({ side: "short", size: U }), { byWallet: true })} />); fireEvent.click(screen.getByTestId("seat-ask-close"));
  expect(signed).toEqual([((P * 12_000n) / 10_000n) * 11n / 10n]); expect(screen.getByTestId("seat-ask-worst").textContent).toMatch(/^Never above/);
});
it("no button that asks, no such line", () => { render(<SeatClose it={item()} d={d(seat({ side: "long", size: U }))} />); expect(screen.getByTestId("seat-close-worst")).toBeTruthy(); expect(screen.queryByTestId("seat-ask-worst")).toBeNull(); });
