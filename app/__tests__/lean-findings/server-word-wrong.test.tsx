// @vitest-environment happy-dom
/**
 * A price server's word can be wrong: the block it saw was dropped, or the order lands after all. Whatever it says, pressing Buy twice in the box makes at most one position.
 * Here the hook of the box runs with the real order flow; the chain below fills an order only with the seat's present number, as the program does.
 */
import { fixtureLimits as TERMS } from "@/__tests__/engine/addons/limits-fixture";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";

const m = vi.hoisted(() => ({ wallet: null as any, lane: null as any, runPlan: vi.fn(), readSeatView: vi.fn(), readPool: vi.fn() }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => m.wallet ?? { publicKey: null } }));
vi.mock("@/lib/engine/addons/context", async (o) => ({ ...(await o<object>()), runPlan: (...a: unknown[]) => m.runPlan(...a) }));
vi.mock("@/lib/engine/addons/seat/read", async (o) => ({ ...(await o<object>()), readPool: (...a: unknown[]) => m.readPool(...a), readSeatView: (...a: unknown[]) => m.readSeatView(...a) }));
// the position that the page works out from a server's word (its sums have rows of their own: after-fill.test.ts)
vi.mock("@/lib/engine/addons/seat/after-fill", async (o) => ({ ...(await o<object>()), afterFill: (_c: unknown, v: any, _b: boolean, f: { px: bigint; qty: bigint }) => ({ ...v, at: Date.now(), ahead: true, seat: { ...v.seat, seq: v.seat.seq + 1n }, account: { ...v.account, positions: [{ side: "long", size: f.qty, notional: 100_000_000n, entry: f.px }] } }) }));
vi.mock("@/lib/engine/addons/seat/servers", async (o) => ({ ...(await o<Record<string, unknown>>()), laneFor: () => m.lane }));

import { useSeat } from "@/hooks/lean/addons/useSeat";
import { deriveSeat, type Order } from "@/lib/engine/addons/seat/orders";
import { seatKey, tellSeat } from "@/lib/engine/addons/seat/live";
import { LATE, SENT_FILLED, codeText, noText } from "@/lib/engine/addons/seat/words";

const U = 1_000_000n, FIRST = 5n, k = () => Keypair.generate().publicKey;
const wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;
const NEVER = { kind: "refused", why: "100", text: "x" }, SAID = { kind: "filled", fill: { sig: "dropped", slot: 101n, px: 100n * U, qty: U, exit: false } };

/** what the chain has at 'confirmed'; `answers` is what the servers say, one for each order */
async function box(answers: object[], startHeld = 0n) {
  const program = k(), owner = k(), cfg = k(), market = k(), portfolio = k(), pool = { program, cfg, percolator: k(), dex: k(), market, lpPortfolio: k(), rcPda: k() };
  const [address] = deriveSeat(program, cfg, owner), chain = { seq: FIRST, held: startHeld, capital: 500n * U, slot: 101, down: false }, sent: Order[] = [], filled: Order[] = [];
  let keys: { place: number; key: PublicKey; end: bigint }[] = [], deposits = 0;
  /** the program's rule: the number has to be the seat's present one, and a fill uses it */
  const land = (o: Order) => { if (o.seq !== chain.seq || BigInt(chain.slot) > o.lastSlot) return false; chain.seq += 1n; chain.held += o.qty; filled.push(o); return true; };
  const view = () => ({ address, seat: { wallet: owner, owner, asked: false, forced: false, askSlot: 0n, askTime: 0n, askQty: 0n, seq: chain.seq, keys, portfolio }, slot: BigInt(chain.slot), at: Date.now(),
    account: { equity: chain.capital, capital: chain.capital, lockedMargin: 0n, positions: chain.held ? [{ side: "long", size: chain.held, notional: 100n * U, entry: 100n * U }] : [] } });
  const bytes = () => { const b = Buffer.alloc(320); b.writeUInt32LE(0x54534c50, 0); b[5] = 1; b.writeBigUInt64LE(chain.seq, 8); owner.toBuffer().copy(b, 16); cfg.toBuffer().copy(b, 48); portfolio.toBuffer().copy(b, 80); if (keys[0]) { keys[0].key.toBuffer().copy(b, 144); b.writeBigUInt64LE(keys[0].end, 176); } return b; };
  m.readPool.mockResolvedValue({ pool, cfg: {} });
  m.readSeatView.mockImplementation(async () => { if (chain.down) throw new Error("fetch failed"); return view(); });
  m.runPlan.mockImplementation(async () => { deposits += 1; chain.capital += 100n * U; chain.slot += 1; return { signature: `dep-${deposits}`, plan: { label: "allow" } }; });
  m.wallet = { publicKey: owner, signTransaction: async (t: unknown) => t };
  m.lane = {
    state: () => ({ alive: 3, away: false, slot: 100n, prices: [100n * U, 100n * U], capUsd: 10_000n * U, minUsd: 5n * U }), subscribe: () => () => {}, open: () => () => {}, slot: () => BigInt(chain.slot),
    send: async (_d: unknown, o: Order, _k: unknown, stage?: (s: string) => void) => { sent.push(o); stage?.("sent"); return answers[sent.length - 1] ?? NEVER; },
  };
  const conn = {
    getAccountInfoAndContext: async () => { if (chain.down) throw new Error("fetch failed"); return { context: { slot: chain.slot }, value: { owner: program, data: bytes() } }; },
    getSlot: async () => chain.slot, getSignatureStatus: async () => ({ value: { slot: chain.slot } }), getSignaturesForAddress: async () => [], getTransaction: async () => null,
  };
  const ctx = { conn, lean: { deployment: { programs: { percolator: pool.percolator }, dex: pool.dex }, accountOf: () => view().account }, dep: { risk: { program }, orderServers: [`ws://word-${market.toBase58()}`] } } as any;
  const item = { riskCfg: cfg, bySeat: true, limitsInput: TERMS, seat: view(), asset: "AAA" } as any;
  tellSeat(seatKey(cfg, owner), view() as any);
  const { result } = renderHook(() => useSeat(ctx, item, async () => {}), { wrapper: wrap });
  await act(async () => { await result.current.enter(0n, true); });
  deposits = 0; chain.capital = 500n * U;
  keys = [{ place: 0, key: result.current.myKey!, end: 1_000_000n }]; chain.slot++;
  act(() => { tellSeat(seatKey(cfg, owner), view() as any); });
  await waitFor(() => expect(result.current.mayTrade).toBe(true));
  const buy = (first?: { amount: bigint }) => { let p!: Promise<boolean>; act(() => { p = result.current.trade({ buys: true, qty: U, worst: 105n * U }, first); }); return p; };
  const pass = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
  return { desk: () => result.current, chain, sent, filled, deposits: () => deposits, land, buy, pass };
}

describe("Buy pressed again after a price server's word that was wrong", () => {
  beforeEach(() => { vi.clearAllMocks(); }); afterEach(() => { vi.useRealTimers(); cleanup(); });

  it("'nothing was filled', and the chain cannot be read: the box is free again. The first order lands: the second press sends nothing and says that the position changed", async () => {
    const b = await box([NEVER]); vi.useFakeTimers();
    b.chain.down = true; const one = b.buy(); await b.pass(500); expect(b.sent).toHaveLength(0); // an opening reads the seat before it is signed
    b.chain.down = false; await b.pass(500); expect(b.sent).toHaveLength(1); b.chain.down = true;
    await b.pass(4_000); expect(await one).toBe(false); expect(b.desk().busy).toBeNull(); expect(b.desk().status?.tone).toBe("bad");
    expect(b.land(b.sent[0]!)).toBe(true); // the word was wrong
    const two = b.buy(); await b.pass(500); expect(b.sent).toHaveLength(1); // not before the chain is read
    b.chain.down = false; await b.pass(6_000); expect(await two).toBe(false);
    expect(b.desk().status?.text).toContain("Your position changed after you pressed: there is one now."); expect(b.sent).toHaveLength(1); expect(b.filled).toHaveLength(1);
  });

  it("'nothing was filled', and the chain does not have the first order yet: the second one has the same number, so only one of the two fills, whichever lands first", async () => {
    for (const turn of [[0, 1], [1, 0]]) {
      const b = await box([NEVER, NEVER]); vi.useFakeTimers();
      const one = b.buy(); await b.pass(4_000); await one; const two = b.buy(); await b.pass(4_000); await two;
      expect(b.sent.map((o) => o.seq)).toEqual([FIRST, FIRST]);
      expect(turn.map((i) => b.land(b.sent[i]!))).toEqual([true, false]); expect(b.chain.held).toBe(U);
      vi.useRealTimers(); cleanup();
    }
  });

  it("'filled', and its block was dropped: the box stays shut until the chain is past the order's last slot, a second press before that sends nothing, and then the page takes the position away and says that nothing happened", async () => {
    const b = await box([SAID, NEVER]); vi.useFakeTimers();
    const one = b.buy(); await b.pass(1_000); expect(b.desk().status?.text).toBe(SENT_FILLED); expect(b.desk().busy).toBe("buy"); expect(b.desk().view?.account.positions).toHaveLength(1); // shown at once
    const two = b.buy(); await b.pass(500); expect(await two).toBe(false); expect(b.sent).toHaveLength(1);
    b.chain.slot = Number(b.sent[0]!.lastSlot); await b.pass(1_000); expect(b.desk().busy).toBe("buy"); // it can still land in this one
    b.chain.slot += 1; await b.pass(4_000); expect(await one).toBe(false); expect(b.desk().busy).toBeNull(); expect(b.desk().status?.text).toBe(LATE);
    expect(b.land(b.sent[0]!)).toBe(false); expect(b.desk().view?.account.positions).toHaveLength(0);
    const three = b.buy(); await b.pass(4_000); await three; expect(b.sent.map((o) => o.seq)).toEqual([FIRST, FIRST]);
  });

  it("adding to an open position with a wallet deposit after a lying refusal does not send a second deposit once the first order landed", async () => {
    const b = await box([NEVER], U); vi.useFakeTimers();
    const one = b.buy({ amount: 100n * U }); await b.pass(500);
    expect(b.deposits()).toBe(1); expect(b.sent).toHaveLength(1);
    b.chain.down = true; await b.pass(4_000); expect(await one).toBe(false); expect(b.desk().busy).toBeNull();
    expect(b.land(b.sent[0]!)).toBe(true); b.chain.down = false;
    const two = b.buy({ amount: 100n * U }); await b.pass(6_000); expect(await two).toBe(false);
    expect(b.desk().status?.text).toMatch(/Your position changed after you pressed/);
    expect(b.sent).toHaveLength(1); expect(b.deposits()).toBe(1);
  });

  it("control: a word that is right leaves the next press free, with the number after it", async () => {
    const b = await box([{ kind: "refused", why: "number", text: noText("number") }, NEVER]); vi.useFakeTimers();
    const one = b.buy(); await b.pass(300); b.chain.seq += 1n; b.chain.slot++; /* something else used the number */ await b.pass(30_000); expect(await one).toBe(false);
    expect([codeText(1045), "The answer got lost. Look at your position before you press again."]).toContain(b.desk().status?.text);
    const two = b.buy(); await b.pass(4_000); await two; expect(b.sent.map((o) => o.seq)).toEqual([FIRST, FIRST + 1n]);
  });
});
