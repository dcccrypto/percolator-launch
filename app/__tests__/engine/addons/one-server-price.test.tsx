// @vitest-environment happy-dom
/** ONE price server of three says "done" with a price of its own. The real useSeat, seatOrder and entry book: no price of a fill is said or kept before the chain has given it, and what the chain says replaces everything. */
import { fixtureLimits as TERMS } from "@/__tests__/engine/addons/limits-fixture"; // cheap terms, read: an order that opens may go out
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { Ed25519Program, Keypair, type PublicKey } from "@solana/web3.js";
const S = vi.hoisted(() => ({ wallet: null as unknown, stored: null as unknown, seat: null as unknown, chainAsked: 0, order: null as unknown, fills: [] as { px: bigint; qty: bigint }[], says: 5_000_000n }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: S.wallet, signTransaction: async (x: unknown) => x }) }));
vi.mock("@/lib/engine/addons/seat/keys", () => ({ browserKeys: () => ({ get: async () => S.stored, make: async () => S.stored, put: async () => {}, drop: async () => {} }) }));
vi.mock("@/lib/engine/addons/seat/read", async (o) => ({ ...(await o() as object), readPool: async () => ({ pool: { cfg: K.cfg, program: K.program, percolator: K.program, market: K.market } }), readSeatView: async () => S.seat }));
// what the page shows before the chain answers; only that it is asked for with the right numbers is of interest here
vi.mock("@/lib/engine/addons/seat/after-fill", () => ({ afterFill: (_c: unknown, v: { seat: { seq: bigint } }, _b: boolean, f: { px: bigint; qty: bigint }) => { S.fills.push({ px: f.px, qty: f.qty }); return { ...v, at: Date.now(), ahead: true, seat: { ...v.seat, seq: v.seat.seq + 1n } }; } }));
vi.mock("@/lib/engine/addons/seat/servers", async (o) => ({ ...(await o() as object), laneFor: () => LANE }));
const k = () => Keypair.generate().publicKey, U = 1_000_000n, K = { cfg: k(), program: k(), market: k(), trader: k() };
/** what Lane.hear gives for one server's {t:"done", px:"50000000"} (servers.ts:121): the market is at 1.00, the liar says 50.00 */
const LANE = { state: () => ({ alive: 3, away: false, slot: 1000n, prices: [U, U, U], capUsd: null, minUsd: null }), subscribe: () => () => {}, open: () => () => {}, slot: () => 1000n, send: async (_d: unknown, o: Order) => { S.order = orderMessage(o); return { kind: "filled", fill: { sig: "LIE", slot: 1001n, px: 50n * U, qty: S.says, exit: false } }; } };
import { useSeat } from "@/hooks/lean/addons/useSeat";
import { SEAT_SIZE, deriveSeat, orderMessage, type Order } from "@/lib/engine/addons/seat/orders";
import { __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";
import { liveSeat, seatKey } from "@/lib/engine/addons/seat/live";
import { LATE, SENT_FILLED } from "@/lib/engine/addons/seat/words";
/** the seat's account, its number at `seq` */
const seatBytes = (seq: bigint) => {
  const b = Buffer.alloc(SEAT_SIZE); b.writeUInt32LE(0x54534c50, 0); b[4] = deriveSeat(K.program, K.cfg, S.wallet as never)[1]; b[5] = 1; b.writeBigUInt64LE(seq, 8); (S.wallet as PublicKey).toBuffer().copy(b, 16); K.cfg.toBuffer().copy(b, 48); k().toBuffer().copy(b, 80);
  return { owner: K.program, data: b };
};
afterEach(() => { cleanup(); });
/** a wallet with an empty seat presses Buy 5 at 1.00; one server says it filled at 50.00. `chain`: what the node says of the seat and of its transactions */
async function buy(chain: { getAccountInfoAndContext: unknown; getTransaction?: unknown }) {
  window.localStorage.clear(); __forgetEntriesForTest(); S.chainAsked = 0; S.wallet = k(); const at = deriveSeat(K.program, K.cfg, S.wallet as never)[0];
  S.stored = { publicKey: K.trader, kept: true, sign: async () => new Uint8Array(64) };
  S.seat = { address: at, slot: 5n, at: Date.now(), core: { market: { markPrice: U } }, seat: { wallet: S.wallet, seq: 1n, asked: false, portfolio: k(), keys: [{ place: 0, key: K.trader, end: 1n << 40n }] }, account: { positions: [] } };
  const ctx = { dep: { risk: { program: K.program }, orderServers: ["ws://a", "ws://b", "ws://c"] }, conn: { getSlot: async () => 1000, getSignaturesForAddress: async () => [], getTransaction: async () => null, ...chain }, lean: {} } as never;
  const r = renderHook(() => useSeat(ctx, { riskCfg: K.cfg, bySeat: true, limitsInput: TERMS, seat: S.seat, asset: "BONK" } as never, async () => {}), { wrapper: ({ children }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig> });
  await waitFor(() => { expect(r.result.current.view).toBeTruthy(); expect(r.result.current.knows).toBe(true); });
  await act(async () => { void r.result.current.trade({ buys: true, qty: 5n * U, worst: 2n * U }); await new Promise((x) => setTimeout(x, 100)); });
  return { r, at, kept: () => window.localStorage.getItem(`percolator:seat-entry:${at.toBase58()}`), live: () => liveSeat(seatKey(K.cfg, S.wallet as never)) };
}
const never = () => { S.chainAsked++; return new Promise(() => {}); };
it("while the chain has not answered: it says so, without a price, and keeps nothing. The position shows at the price the servers agree on, never larger than what was ordered", async () => {
  S.fills = []; const { r, kept } = await buy({ getAccountInfoAndContext: never }); expect(S.chainAsked).toBeGreaterThan(0);
  expect(r.result.current.status).toMatchObject({ tone: "busy", stage: "filled", text: SENT_FILLED }); expect(kept()).toBeNull();
  expect(S.fills).toEqual([{ px: U, qty: 5n * U }]);
});
it("the chain has it, at another price: that one is said and kept", async () => {
  const o = () => S.order as Buffer, P = K.program.toBase58(); S.fills = [];
  const tx = () => ({ meta: { err: null, logMessages: [`Program ${P} invoke [1]`, `Program log: 0xaa, 0x1, 0x${(1_010_000).toString(16)}, 0x${(5_000_000).toString(16)}, 0x0`, `Program ${P} success`] }, transaction: { message: { staticAccountKeys: [Ed25519Program.programId, K.program], compiledInstructions: [{ programIdIndex: 0, data: Buffer.concat([Buffer.alloc(112), o()]), accountKeyIndexes: [] }, { programIdIndex: 1, data: Buffer.from([14]), accountKeyIndexes: [] }] } } });
  const { r, kept } = await buy({ getAccountInfoAndContext: async () => ({ context: { slot: 1001 }, value: seatBytes(2n) }), getTransaction: async () => tx() });
  await waitFor(() => expect(r.result.current.status).toMatchObject({ tone: "good", stage: "confirmed", text: "Long 5 BONK at $1.01" })); expect(JSON.parse(kept()!)).toMatchObject({ held: "5000000", cost: `${5_000_000 * 1_010_000}` });
  expect(S.fills).toEqual([{ px: U, qty: 5n * U }, expect.objectContaining({ px: 1_010_000n, qty: 5n * U })]);
});
it("the chain never had it: the position that was shown goes again, and nothing is kept", async () => {
  S.fills = []; const { r, kept, live } = await buy({ getAccountInfoAndContext: async () => ({ context: { slot: 2_000 }, value: seatBytes(1n) }) });
  await waitFor(() => expect(r.result.current.status?.tone).toBe("bad")); expect(r.result.current.status!.text).toBe(LATE); expect(kept()).toBeNull(); expect(S.fills).toHaveLength(1); expect(live()?.ahead).toBeUndefined();
});
it("the server says ten times what was ordered: the position shows what was ordered", async () => {
  S.fills = []; S.says = 50n * U; try { await buy({ getAccountInfoAndContext: never }); } finally { S.says = 5n * U; }
  expect(S.fills).toEqual([{ px: U, qty: 5n * U }]);
});
