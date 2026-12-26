// @vitest-environment happy-dom
/** A close asked with the wallet is filled by the keepers some seconds later. "Your close is asked. It fills at the next price" may not stand there after that */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";
import type { ReactNode } from "react";

const m = vi.hoisted(() => ({ wallet: null as unknown, lane: null as unknown, readSeatView: vi.fn(), readPool: vi.fn() }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => m.wallet ?? { publicKey: null } }));
vi.mock("@/lib/engine/addons/seat/plans", async (o) => ({ ...(await o<object>()), planAskClose: async () => ({ label: "ask", instructions: [], signers: [] }) }));
vi.mock("@/lib/engine/addons/context", async (o) => ({ ...(await o<object>()), runPlan: async (_d: unknown, _l: string, plan: () => Promise<unknown>) => ({ plan: await plan(), signature: "S" }) }));
vi.mock("@/lib/engine/addons/seat/read", async (o) => ({ ...(await o<object>()), readPool: (...a: unknown[]) => m.readPool(...a), readSeatView: (...a: unknown[]) => m.readSeatView(...a) }));
vi.mock("@/lib/engine/addons/seat/servers", async (o) => ({ ...(await o<object>()), laneFor: () => m.lane }));
import { useSeat } from "@/hooks/lean/addons/useSeat";
import { deriveSeat } from "@/lib/engine/addons/seat/orders";
import { seatKey, tellSeat } from "@/lib/engine/addons/seat/live";
import { ASKED, askSaid, PART_ONLY, PAST_LIMIT } from "@/lib/engine/addons/seat/words";

const U = 1_000_000n, k = () => Keypair.generate().publicKey;
const wrap = ({ children }: { children: ReactNode }) => <SWRConfig value={{ provider: () => new Map() }}>{children}</SWRConfig>;
let slot = 100n;
async function mount() {
  const program = k(), percolator = k(), dex = k(), owner = k(), cfg = k(), market = k(), pool = { program, cfg, percolator, dex, market, lpPortfolio: k(), rcPda: k() }, [address] = deriveSeat(program, cfg, owner);
  const portfolio = k(), view = (size: bigint, asked: boolean) => ({ address, slot: ++slot, at: Date.now() + Number(slot), seat: { wallet: owner, owner, asked, forced: false, askSlot: asked ? slot : 0n, ownSlot: asked ? slot : 0n, askTime: 0n, askQty: 0n, seq: 5n, keys: [], portfolio }, account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: size ? [{ side: "long", size, notional: 50n * U, market }] : [] } });
  const chain = (size: bigint, asked: boolean) => { const v = view(size, asked); m.readSeatView.mockResolvedValue(v); act(() => { tellSeat(seatKey(cfg, owner), v as never); }); };
  m.readPool.mockResolvedValue({ pool, cfg: {} }); chain(7n * U, false);
  m.lane = { state: () => ({ alive: 1, away: true, slot, prices: [], capUsd: 10_000n * U, minUsd: 5n * U }), subscribe: () => () => {}, open: () => () => {}, slot: () => slot };
  m.wallet = { publicKey: owner, signTransaction: async (t: unknown) => t };
  const ctx = { conn: { getSlot: async () => 100, getSignatureStatus: async () => ({ value: { slot: 100 } }), getAccountInfoAndContext: async () => { throw new Error("none"); } }, lean: { deployment: { programs: { percolator }, dex } }, dep: { risk: { program }, orderServers: [`ws://own-22-${market.toBase58()}`] } } as never;
  const h = renderHook(() => useSeat(ctx, { riskCfg: cfg, bySeat: true, asset: "AAA" } as never, async () => {}), { wrapper: wrap });
  await waitFor(() => expect(h.result.current.view?.account.positions.length).toBe(1));
  await act(async () => { await h.result.current.askClose(); });
  return { chain, text: () => h.result.current.status?.text ?? null, h };
}
beforeEach(() => { slot = 100n; }); afterEach(() => { cleanup(); vi.clearAllMocks(); });

it("says that it is asked until the chain shows it, leaves it to the ticket's notice then, and says closed when it is", async () => {
  const { chain, text } = await mount();
  expect(text()).toBe(ASKED); // the chain still shows the seat from before
  chain(7n * U, true); await waitFor(() => expect(text()).toBeNull());
  chain(0n, false); await waitFor(() => expect(text()).toBe("Closed."));
  chain(3n * U, false); await new Promise((r) => setTimeout(r, 20)); expect(text()).toBe("Closed."); // a new position says nothing about the old one
});
it("a fill that is seen at once, and one that took a part only", async () => {
  const a = await mount(); a.chain(0n, false); await waitFor(() => expect(a.text()).toBe("Closed.")); cleanup();
  const b = await mount(); b.chain(2n * U, false); await waitFor(() => expect(b.text()).toBe(PART_ONLY)); expect(b.h.result.current.status?.tone).toBe("bad");
});
it("a close that the chain showed and that is gone with the position as it was: the price was past the limit, and that is said (aw9-app-money-1226)", async () => {
  const { chain, text, h } = await mount(); chain(7n * U, true); await waitFor(() => expect(text()).toBeNull());
  chain(7n * U, false); await waitFor(() => expect(text()).toBe(PAST_LIMIT)); expect(h.result.current.status?.tone).toBe("bad");
});
it("the rule alone", () => {
  expect(askSaid(5n, { held: 5n, asked: false }, true)).toEqual({ bad: true, text: PAST_LIMIT }); expect(askSaid(5n, { held: 5n, asked: true }, true)).toBeNull();
  expect(askSaid(5n, { held: 5n, asked: false })).toBeNull(); expect(askSaid(-5n, { held: -5n, asked: true })).toBeNull(); expect(askSaid(-5n, { held: -2n, asked: true })).toBeNull();
  expect(askSaid(-5n, { held: 0n, asked: false })).toEqual({ bad: false, text: "Closed." }); expect(askSaid(-5n, { held: -2n, asked: false })).toEqual({ bad: true, text: PART_ONLY });
});
