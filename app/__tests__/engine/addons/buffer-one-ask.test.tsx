// @vitest-environment happy-dom
/** Leaving a loss buffer when the waiting fees cannot be paid out: one question for each way out, counted in presses of the real panel. The chain's answers are made by hand. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig, mutate as forget } from "swr";
import { Keypair, TransactionInstruction } from "@solana/web3.js";
import type { StakeView } from "@percolator/lean";

const h = vi.hoisted(() => ({ stakes: [] as unknown[], sent: [] as string[][], waiting: null as unknown, payout: null as unknown, reads: 0, partAfter: 0, payoutRefused: false, walletClosed: 0, steps: [] as string[] }));
vi.mock("@percolator/lean", async (orig) => ({ ...(await orig<object>()), readStake: async () => ({ stake: h.stakes[0], read: { account: () => null } }), poolWithdrawIxs: async () => [], poolRequestIxs: async () => [], poolCloseIxs: async () => [], poolDepositIxs: async () => [] }));
vi.mock("@solana/spl-token", async (orig) => ({ ...(await orig<object>()), getAssociatedTokenAddressSync: () => wallet }));
vi.mock("@/lib/engine/addons/launcher/earnings", async (orig) => ({ ...(await orig<object>()), waitingIn: async (_c: unknown, _m: unknown, _i: unknown, _a: unknown, part: boolean) => { if (part && h.partAfter) { await new Promise((r) => setTimeout(r, h.partAfter)); return h.waiting; } return part ? h.waiting : { ...(h.waiting as object), toBuffer: null }; }, planPayoutFirst: async (_c: unknown, _a: unknown, stays?: () => void) => { h.reads++; if (h.payout === "silent") return new Promise(() => {}); if (h.payout === "none") { stays?.(); return null; } if (h.payout instanceof Error) throw h.payout; return h.payout; } }));
vi.mock("@/lib/engine/addons/my-money", () => ({ readBuffers: async () => [...h.stakes] }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({}) }));
vi.mock("@/components/lean/kit/toast", () => ({ orderToast: () => ({ sign: (t: string) => h.steps.push(t), done: (t: string) => h.steps.push(t), fail: (t: string) => h.steps.push(t) }) }));
/** a send: refused before the wallet when the chain says no to the payout; `walletClosed`: so many times the window is closed without a signature */
vi.mock("@/lib/engine/addons/context", async (orig) => ({ ...(await orig<object>()), runPlan: async (d: { onStatus?: (m: string) => void; wallet?: { signTransaction?: (x: unknown) => Promise<unknown> } }, label: string, plan: () => Promise<{ instructions: TransactionInstruction[] }>) => {
  const p = await plan(), what = p.instructions.map((ix) => (ix.programId.equals(payer) ? "payout" : "step"));
  if (h.payoutRefused && what.includes("payout")) throw new Error("custom program error: 0x38e");
  d.onStatus?.(label); await d.wallet?.signTransaction?.({});
  if (h.walletClosed) { h.walletClosed--; throw new Error("User rejected the request."); }
  h.sent.push(what); return { signature: "s" };
} }));
import { BufferPanel } from "@/components/lean/addons/BufferPanel";
import { planBufferTake } from "@/lib/engine/addons/buffer";
import { FEE_ACCOUNT_SILENT } from "@/lib/engine/addons/launcher/fee-account";

const key = () => Keypair.generate().publicKey, wallet = key(), market = key(), dex = key(), payer = key(), U = 1_000_000n, CENT = 10_000n;
const ctx = { conn: {}, dep: {}, lean: { deployment: { programs: { percolator: key(), insuranceModule: key() }, dex, quoteMint: key() }, client: { vaultAccounts: async () => ({ mint: key(), vault: key() }) } } } as never;
const locking = { ...(ctx as object), dep: { openingStake: { program: key() }, risk: { program: key() } } } as never;
const front = () => ({ label: "claim your fees", signers: [], instructions: [new TransactionInstruction({ programId: payer, keys: [], data: Buffer.from([2]) })] });
const address = key(), poolAt = key();
type Way = { name: string; locked: boolean; take: boolean };
const WAYS: Way[] = [{ name: "ask", locked: false, take: false }, { name: "take", locked: false, take: true }, { name: "opening stake, ask", locked: true, take: false }, { name: "opening stake, take", locked: true, take: true }];
const stake = (w: Way, money: bigint): StakeView => {
  const shares = 100n * U;
  return { address, receipt: { shares }, ...(w.locked ? { lock: { at: "free", end: null, amount: 100n * U } } : {}), pool: { address: poolAt, market, marketId: 1n, withdrawDelaySlots: 150n, cooldownSlots: 0n, slot: 1_000n, cash: money, money, pool: { totalShares: shares, dex }, closed: null }, worth: money, cooldownUntil: 0n, request: w.take ? { shares, most: 100n * U, unlockSlot: 900n } : null } as never;
};
const waits = (fees: bigint) => { h.waiting = { resolved: false, fees, toBuffer: fees }; };
const show = (w: Way) => render(<SWRConfig value={{ dedupingInterval: 0 }}><BufferPanel ctx={w.locked ? locking : ctx} wallet={wallet} market={market} /></SWRConfig>);
beforeEach(async () => { await forget(() => true, undefined, { revalidate: false }); h.stakes = []; h.sent = []; h.waiting = null; h.payout = new Error(FEE_ACCOUNT_SILENT); h.reads = 0; h.partAfter = 0; h.payoutRefused = false; h.walletClosed = 0; h.steps = []; });
afterEach(() => { cleanup(); vi.useRealTimers(); });

const enabled = async (id: string) => { const b = await screen.findByTestId(id); await waitFor(() => expect((b as HTMLButtonElement).disabled).toBe(false), { timeout: 3_000 }); return b; };
const pressId = (w: Way) => (w.take ? "buffer-take" : w.locked ? "buffer-ask" : "buffer-out-submit");
/** one press of the way out, as a person does it: for a part-free ask the box is opened and Max pressed, again when what it holds is more than is there now */
async function press(w: Way) {
  if (!w.take && !w.locked) {
    if (!screen.queryByTestId("buffer-out-box")) fireEvent.click(await enabled("buffer-ask"));
    fireEvent.click(await screen.findByTestId("buffer-out-max"));
  }
  fireEvent.click(await enabled(pressId(w)));
  await waitFor(() => expect(screen.getByTestId("buffer-said").textContent).toBeTruthy(), { timeout: 3_000 });
}
const GIVE_UP = 12;
/** presses until the step is sent; `between`: what the market does before each press after the first */
async function presses(w: Way, between?: (n: number) => void) {
  for (let n = 1; n <= GIVE_UP; n++) {
    if (n > 1 && between) { between(n); await act(async () => { await forget(() => true); }); }
    await press(w);
    if (h.sent.length) return n;
  }
  return Infinity;
}
/** `grow`: 20 cents more of fees wait before each further press; `lose`: the fund is a cent smaller */
const busy = (w: Way, grow = true, lose = true) => { let fees = 2n * CENT, money = 100n * U; h.stakes = [stake(w, money)]; waits(fees); return () => { if (grow) fees += 20n * CENT; if (lose) money -= CENT; h.stakes = [stake(w, money)]; waits(fees); }; };

const MARKETS = [["fees grow by 20 cents", true, false], ["the fund loses a cent", false, true], ["both", true, true]] as const;
it.each(WAYS.flatMap((w) => MARKETS.map(([what, grow, lose]) => [w.name, what, w, grow, lose] as const)))("%s, %s between presses: out at the second press", async (_, __, w, grow, lose) => {
  const next = busy(w, grow, lose); show(w);
  expect(await presses(w, next)).toBe(2);
});
it.each([12, 9])("take: fees grow by %i%% between presses: out at the second press", async (p) => {
  const percent = BigInt(p), w = WAYS[1]!; let fees = 500n * U; h.stakes = [stake(w, 100n * U)]; waits(fees); show(w);
  expect(await presses(w, () => { fees += (fees * percent) / 100n; waits(fees); })).toBe(2);
});
it.each([["the account is not read", new Error(FEE_ACCOUNT_SILENT), false], ["the node refuses for rate", new Error("429 Too Many Requests"), false], ["no account can take the part", "none", false], ["the chain refuses the payout", "built", true]] as const)("take, the payout never possible (%s): the first press asks, the second goes", async (_, payout, refused) => {
  const w = WAYS[1]!; h.stakes = [stake(w, 100n * U)]; waits(5n * U); h.payout = payout === "built" ? front() : payout; h.payoutRefused = refused; show(w);
  expect(await presses(w)).toBe(2); expect(h.sent).toEqual([["step", "step"]]);
});
it("nobody leaves fees unsaid: asked with the sum of then before the wallet, and told the sum of now before it opens and after", async () => {
  const w = WAYS[1]!; h.stakes = [stake(w, 100n * U)]; waits(2n * CENT); show(w);
  await press(w);
  expect(h.sent).toEqual([]); expect(screen.getByTestId("buffer-said").textContent).toContain("$0.02 of fees wait");
  expect(screen.getByTestId("buffer-said").textContent).toContain("however much waits by then");
  waits(500n * U); h.steps = []; await press(w);
  expect(h.steps.find((s) => s.includes("Waiting for your wallet"))).toContain("$500.00");
  expect(screen.getByTestId("buffer-said").textContent).toContain("$500.00");
});
it.each(WAYS)("$name: a wallet that is closed does not use the yes up", async (w) => {
  const next = busy(w); show(w);
  await press(w); h.walletClosed = 1; next(); await act(async () => { await forget(() => true); });
  await press(w); expect(h.sent).toEqual([]);
  next(); await act(async () => { await forget(() => true); });
  await press(w); expect(h.sent.length).toBe(1);
});
it("the yes lasts 2 minutes from the question, also after a closed wallet", async () => {
  const w = WAYS[1]!, now = vi.spyOn(Date, "now"), from = 1_800_000_000_000; now.mockReturnValue(from);
  h.stakes = [stake(w, 100n * U)]; waits(5n * U); show(w);
  await press(w); h.walletClosed = 1; await press(w);
  now.mockReturnValue(from + 120_001); await press(w); expect(h.sent).toEqual([]);
  expect(screen.getByTestId("buffer-said").textContent).toContain("Press again within 2 minutes"); now.mockRestore();
});
it("a yes for one way out is not a yes for another", async () => {
  const w = WAYS[0]!; h.stakes = [stake(w, 100n * U)]; waits(5n * U); show(w);
  await press(w);
  const t = WAYS[1]!; h.stakes = [stake(t, 100n * U)]; await act(async () => { await forget(() => true); });
  await press(t); expect(h.sent).toEqual([]);
});
/** a press with a node that never answers about the payout: how long until the page says something */
async function waited(w: Way) {
  const b = await enabled(pressId(w)); vi.useFakeTimers(); fireEvent.click(b);
  let ms = 0;
  while (ms < 30_000 && !screen.queryByTestId("buffer-said")) { await act(async () => { await vi.advanceTimersByTimeAsync(500); }); ms += 500; }
  await act(async () => { await vi.advanceTimersByTimeAsync(2_000); }); vi.useRealTimers();
  return ms;
}
it("a silent node: the 12 s payout wait runs once, not again after the yes, also behind a closed wallet", async () => {
  const w = WAYS[1]!; h.stakes = [stake(w, 100n * U)]; waits(5n * U); h.payout = "silent"; show(w);
  expect(await waited(w)).toBe(12_000); expect(h.sent).toEqual([]);
  h.walletClosed = 1; expect(await waited(w)).toBe(3_000);
  expect(await waited(w)).toBe(3_000); expect(h.sent).toEqual([["step", "step"]]); expect(h.reads).toBe(3);
});
it("a node that falls silent only after the question: waited for in full once", async () => {
  const w = WAYS[1]!; h.stakes = [stake(w, 100n * U)]; waits(5n * U); h.payout = new Error("429 Too Many Requests"); show(w);
  await press(w); h.payout = "silent"; h.walletClosed = 1;
  expect(await waited(w)).toBe(12_000); expect(await waited(w)).toBe(3_000);
});
it("after a silent node, a payout that answers quickly at the second press still goes in front", async () => {
  const w = WAYS[1]!; h.stakes = [stake(w, 100n * U)]; waits(5n * U); h.payout = "silent"; show(w);
  await waited(w); h.payout = front(); await press(w);
  expect(h.sent).toEqual([["payout", "step", "step"]]);
});
it("after a silent node, the buffer's part in the fees is still waited for in full: the amount goes with the payout in front", async () => {
  h.stakes = [stake(WAYS[1]!, 0n)]; h.waiting = { resolved: false, fees: 50n * U, toBuffer: 8n * U }; h.payout = front(); h.partAfter = 4_000; vi.useFakeTimers();
  const built = planBufferTake(ctx, { receipt: address, owner: wallet }, "brief").then((p) => p.instructions.find((ix) => ix.data.length === 17)!.data.readBigUInt64LE(9), (e: Error) => e.message);
  await vi.advanceTimersByTimeAsync(4_000);
  expect(await built).toBe(7_920_000n);
});
