// @vitest-environment node
/** The press of "Take out" with the app's rule on the starting money, on the real programs: what is above it goes out, the rest stays while the market is open, and it is never stuck once the market has ended or lost its price. */
import { afterEach, describe, expect, it, vi } from "vitest";
const net = vi.hoisted(() => ({ send: null as null | ((ixs: unknown[], signers: unknown[]) => { ok: boolean; code?: unknown }), sent: 0 }));
vi.mock("@/lib/tx", async (o) => ({ ...(await o<object>()), sendTx: async (a: { instructions: unknown[]; signers?: unknown[] }) => { const r = net.send!(a.instructions, a.signers ?? []); if (!r.ok) throw new Error(`custom program error: 0x${Number(r.code).toString(16)}`); net.sent++; return "sig"; } }));
import { Transaction, type Keypair, type VersionedTransaction } from "@solana/web3.js";
import { getTransactionDecoder } from "@solana/kit";
import { STATUS, companions, startWindDown } from "@percolator/lean";
import { readLiquidity, withdrawPress } from "@/lib/engine/addons/views/lp-withdraw";
import { freeOf } from "@/lib/engine/addons/views/start-money";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, deliver, realWorld, sitDown, walletOf, poolsFromBeforeTheLock } from "./real-world";

poolsFromBeforeTheLock();

const { riskController: RC, poolOrders: PO } = companions, PRICE = 100n * U, DAY = 216_000n;
async function world() {
  invalidateReads(); net.sent = 0;
  const s = await realWorld("user", PRICE), { w, x, ctx, desk } = s, creator = x.creator as Keypair; vi.spyOn(Date, "now").mockImplementation(() => Number(w.time) * 1000);
  for (let i = 0; i < 6; i++) { w.warp(120n); w.post(x, PRICE); w.crank(x); w.send([RC.crank(w.addons.riskController, { cfg: x.keys.cfg, market: x.market, lpPortfolio: x.keys.lpPortfolio })]); }
  // the kit's test run signs with the world's payer only; a node checks no signature there, so the creator signs for themselves
  (ctx.conn as unknown as { simulateTransaction: unknown }).simulateTransaction = async (tx: VersionedTransaction, o?: { accounts?: { addresses: string[] } }) => {
    const t = new Transaction({ feePayer: creator.publicKey, recentBlockhash: w.svm.latestBlockhash() }).add(...Transaction.populate(tx.message as never, []).instructions); t.sign(creator);
    const r = w.svm.simulateTransaction(getTransactionDecoder().decode(t.serialize()) as never), ok = typeof r.postAccounts === "function";
    if (!ok) { const text = String(r.toString?.() ?? r), m = /InstructionError\((\d+), Custom\((\d+)\)\)/.exec(text); return { value: { err: m ? { InstructionError: [Number(m[1]), { Custom: Number(m[2]) }] } : text.slice(0, 300), logs: [], accounts: null } }; }
    const after = r.postAccounts() as { address: string; data: Uint8Array }[]; return { value: { err: null, logs: [], accounts: o?.accounts?.addresses.map((k) => { const a = after.find((y) => y.address === k); return a ? { data: [Buffer.from(a.data).toString("base64"), "base64"] } : null; }) ?? null } };
  };
  const read = async () => { invalidateReads(); return readLiquidity(ctx, { cfgAddress: x.keys.cfg, wallet: creator.publicKey }); }, vault = async () => (await read()).book!.capital;
  /** what the hook sends for the button (useMarketLimits.ts lpWithdraw) */
  const take = async (amount: bigint, start: bigint | null) => { net.send = deliver(w, [creator]); const before = net.sent, r = await withdrawPress({ ctx, wallet: walletOf(creator.publicKey), sleep: async () => {} }, { cfgAddress: x.keys.cfg, amount, startOf: async () => start }); return { kind: r.kind, text: "text" in r ? r.text : "", sent: net.sent - before }; };
  const free = async (start: bigint | null) => freeOf(await read(), start);
  /** a trader comes and goes again: the vault's account keeps its place in the market */
  const visit = async () => {
    const mine = await sitDown(s, 200n * U, U / 2n), nacl = (await import("tweetnacl")).default, v = (await PO.readSeat(s.conn, x.keys, s.wallet.publicKey))!; w.warp(120n); w.post(x, PRICE); w.crank(x);
    const bytes = PO.orderMessage({ seat: v.address, seq: v.seq, qty: PO.ALL, worst: 60n * U, buys: false, reduceOnly: true, madeSlot: w.slot as bigint, lastSlot: (w.slot as bigint) + 40n });
    const r = desk.fill({ order: bytes.toString("base64"), sig: Buffer.from(nacl.sign.detached(bytes, s.wallet.secretKey)).toString("base64"), key: s.wallet.publicKey.toBase58(), portfolio: mine.toBase58() }); expect(r.ok, `close ${r.code}`).toBe(true);
  };
  return { ...s, creator, read, vault, take, free, visit, end: () => w.send([startWindDown(w.programs.percolator, { market: x.market })]).must() };
}
afterEach(() => { vi.restoreAllMocks(); });

describe.skipIf(!SDK)("take out, with what the market was started with", () => {
  it("open: what is above goes out, one atom more does not; nothing is sent when the amount could not be read", async () => {
    const t = await world(), all = await t.vault(), start = all - 100n * U; expect(await t.free(start)).toBe(100n * U);
    expect(await t.take(100n * U + 1n, start)).toMatchObject({ kind: "refused", sent: 0, text: expect.stringMatching(/stays in while the market is open\. 100 USDC is above it\. Nothing was sent\./) });
    expect(await t.take(1n, null)).toMatchObject({ kind: "refused", sent: 0, text: expect.stringMatching(/could not be read/) });
    expect(await t.take(100n * U, start)).toMatchObject({ kind: "sent", sent: 1 }); expect(await t.vault()).toBe(start); expect(await t.take(1n, start)).toMatchObject({ kind: "refused", sent: 0, text: expect.stringMatching(/Nothing is above it now/) });
  }, 240_000);
  it("while somebody has a position it is the programs that say no, as before", async () => { const t = await world(); await sitDown(t, 5n * U, U / 20n); expect(await t.take(U, 0n)).toMatchObject({ kind: "refused", sent: 0, text: expect.not.stringMatching(/start with/) }); }, 240_000);
  it("the price stops: less than a day nothing of the start; after a day all of it, with nobody in the market", async () => {
    const t = await world(), all = await t.vault(); t.w.warp(DAY - 5_000n); expect(await t.free(all)).toBe(0n); expect(await t.take(all, all)).toMatchObject({ kind: "refused", sent: 0 });
    t.w.warp(6_000n); expect((await t.read()).unpriced).toBe(true); expect(await t.free(null)).toBe(all); expect(await t.take(all, null)).toMatchObject({ kind: "sent" }); expect(await t.vault()).toBe(0n);
  }, 240_000);
  it("the same after a trader came and went", async () => { const t = await world(); await t.visit(); const all = await t.vault(); expect(await t.take(U, all)).toMatchObject({ kind: "refused", sent: 0 }); t.w.warp(DAY + 5_000n); expect((await t.read()).unpriced).toBe(true); expect(await t.take(await t.vault(), null)).toMatchObject({ kind: "sent" }); }, 240_000);
  it("ended: all of it comes out by the same button, also when the vault is below what it was started with", async () => {
    const t = await world(), all = await t.vault(), start = all + 500n * U; expect(await t.free(start)).toBe(0n); expect(await t.take(U, start)).toMatchObject({ kind: "refused", sent: 0 });
    t.w.warp(10_500n); t.end(); expect((await t.read()).status).toBe(STATUS.WINDDOWN); expect(await t.free(start)).toBe(all); expect(await t.take(all, start)).toMatchObject({ kind: "sent" }); expect(await t.vault()).toBe(0n);
  }, 240_000);
});
