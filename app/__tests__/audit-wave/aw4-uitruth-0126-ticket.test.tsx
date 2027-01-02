// @vitest-environment happy-dom
/**
 * aw4-uitruth-0126, trade ticket, findings 01 and 04, turned round from the check's proofs.
 *   01: the liquidation price is not where everything is lost (the maintenance margin is still the trader's there), and the ticket must not say so.
 *   04: how far the expected fill is from the price now stands beside "You get in at", on the page without opening anything.
 * Harness from __tests__/engine/addons/lever-ticket.test.tsx (5x market, mm 10 %, spread, fee 0.10 %).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: 5_000_000_000n as bigint | null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ ...acc, actions: { busy: null }, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { SeatTicket } from "@/components/lean/addons/SeatTicket";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const U = 1_000_000n, F = fixtureLimits, P = F.market.markPrice, at = Keypair.generate().publicKey;
const limits = { ...F, cfg: { ...F.cfg, ceilX100: 500n, lLaunch: 500n }, market: { ...F.market, imBps: 2_000n, mmBps: 1_000n } };
const item = (o: object = {}) => ({ address: at, label: "NEET", asset: "NEET", markPrice: P, limitsInput: limits, limits: { spreadBps: 100n, roomBuy: 100n * U, roomSell: 100n * U, maxLevX100: 500n }, margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n }, position: null, status: 0, funding: { kind: "none" }, trading: { stage: "ready" }, ...o }) as unknown as MarketItem;
const view = () => ({ address: at, seat: { asked: false, askTime: 0n, askSlot: 0n, keys: [], portfolio: at }, account: { equity: 100n * U, capital: 100n * U, lockedMargin: 0n, positions: [] } });
const desk = (o: object = {}) => ({ view: view(), readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U }, mayTrade: true, knows: true, myKey: null, busy: null, status: null, trade: async () => true, close: async () => true, ...o }) as unknown as SeatDesk;
const show = (buys = true) => render(<SeatTicket it={item()} d={desk()} buys={buys} setBuys={() => {}} />);
const el = (id: string) => screen.getByTestId(id) as HTMLInputElement, text = (id: string) => screen.getByTestId(id).textContent!, num = (id: string) => Number(text(id).replace(/[^0-9.]/g, ""));
const visible = (e0: Element): boolean => { for (let e: Element | null = e0; e; e = e.parentElement) if (e.tagName === "DETAILS" && !(e as HTMLDetailsElement).open) return false; return true; };
const rowName = (id: string) => screen.getByTestId(id).closest("dd")!.parentElement!.querySelector("dt")!.textContent;
beforeEach(() => { acc.wallet = Keypair.generate().publicKey; acc.tokenBalance = 5_000n * U; });
afterEach(() => { cleanup(); __forgetTypedForTest(); });

describe("01: the liquidation price is called that", () => {
  it("4x long with $100: 'Liquidation at', and nowhere that everything is lost there", () => {
    show(); fireEvent.change(el("seat-money"), { target: { value: "100" } }); fireEvent.change(el("seat-lever"), { target: { value: "4" } });
    expect(rowName("seat-liq")).toBe("Liquidation at");
    expect(screen.getByTestId("seat-ticket").textContent).not.toMatch(/lose everything/i);
    // why: at that price the account still holds the maintenance margin, about a third of the money put in
    const liq = num("seat-liq"), size = Number(/\$([\d,.]+)/.exec(text("seat-size"))![1]!.replace(/,/g, "")) / (Number(P) / 1e6), left = num("seat-margin") - size * (Number(P) / 1e6 - liq);
    expect(left).toBeGreaterThan(30);
    expect(Math.abs(left - 0.1 * size * liq)).toBeLessThan(1);
  });
  it("where the money covers the whole position there is no such price, and it is not called a total loss either", () => {
    show(); fireEvent.change(el("seat-money"), { target: { value: "50" } });
    expect(text("seat-size")).toMatch(/^\$(49|50)\./);
    expect(text("seat-liq")).toBe("None"); fireEvent.click(el("seat-liq-why")); expect(screen.getByTestId("seat-liq-why").nextElementSibling!.textContent).toBe("Your money covers all of it, down to a price of zero. This can change: funding you pay lowers the money behind it.");
    expect(rowName("seat-liq")).toBe("Liquidation price");
  });
});

describe("04: how far the fill is from the price now stands beside 'You get in at'", () => {
  it("long: above, on the page from the start, and it is the distance of the price shown from the price now", () => {
    show();
    for (const start of [true, false]) {
      if (!start) { fireEvent.change(el("seat-money"), { target: { value: "100" } }); fireEvent.change(el("seat-lever"), { target: { value: "4" } }); }
      expect(visible(screen.getByTestId("seat-off"))).toBe(true);
      expect(rowName("seat-off")).toBe("You get in at");
      expect(screen.getByTestId("seat-off").closest("dd")).toBe(screen.getByTestId("seat-expected").closest("dd"));
      expect(text("seat-off")).toMatch(/^(from )?\+\d+\.\d\d%$/);
      expect(Math.abs(num("seat-off") - (num("seat-expected") / (Number(P) / 1e6) - 1) * 100)).toBeLessThan(0.02);
    }
    expect(screen.getAllByTestId("seat-off")).toHaveLength(1);
  });
  it("short: below", () => {
    show(false); fireEvent.change(el("seat-lever"), { target: { value: "3" } });
    expect(visible(screen.getByTestId("seat-off"))).toBe(true);
    expect(text("seat-off")).toMatch(/^−\d+\.\d\d%$/);
  });
});
