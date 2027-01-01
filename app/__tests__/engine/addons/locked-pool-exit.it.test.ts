// @vitest-environment node
/** The creator's way out of a pool with the creator's lock, as every pool launched since the program update has it, on the REAL programs, by the page's own presses (needs the SDK's checkout and the program files, see way-out-walk.it.test.ts). */
import { afterEach, describe, expect, it, vi } from "vitest";
const net = vi.hoisted(() => ({ send: null as null | ((ixs: unknown[], signers: unknown[]) => { ok: boolean; code?: unknown }), sent: 0 }));
vi.mock("@/lib/tx", async (o) => ({ ...(await o<object>()), sendTx: async (a: { instructions: unknown[]; signers?: unknown[] }) => { const r = net.send!(a.instructions, a.signers ?? []); if (!r.ok) throw new Error(`custom program error: 0x${Number(r.code).toString(16)}`); net.sent++; return "sig"; } }));
import { Keypair, Transaction, type VersionedTransaction } from "@solana/web3.js";
import { getTransactionDecoder } from "@solana/kit";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { STATUS, startWindDown } from "@percolator/lean";
import { runPlan } from "@/lib/engine/addons/context";
import { planEndMarket } from "@/lib/engine/addons/seat/plans";
import { __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";
import { whyNot } from "@/lib/engine/addons/seat/words";
import { lockLine, lpWays, planLpWithdraw, readLiquidity, withdrawPress } from "@/lib/engine/addons/views/lp-withdraw";
import { noticeIx } from "@/lib/engine/addons/views/lock";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";
import { forgetScans } from "@/lib/engine/scan";
import { SDK, U, deliver, realWorld, sitDown, walletOf } from "./real-world";

const PRICE = 100n * U, DAY = 216_000n;
/* eslint-disable @typescript-eslint/no-explicit-any -- the SDK's test world has no types here */
async function world() {
  __clearProofsForTest(); __forgetEntriesForTest(); invalidateReads(); forgetScans(); net.sent = 0;
  const s = await realWorld("user", PRICE), { w, x, ctx } = s, creator = x.creator as Keypair; vi.spyOn(Date, "now").mockImplementation(() => Number(w.time) * 1000);
  // a node checks no signature in a test run; the kit's stand-in signs with the world's payer only, so here the creator signs for themselves. The refusal and its code are the programs' own
  const kit = ctx.conn.simulateTransaction.bind(ctx.conn) as unknown as (tx: VersionedTransaction, o?: unknown) => Promise<unknown>;
  (ctx.conn as unknown as { simulateTransaction: unknown }).simulateTransaction = async (tx: VersionedTransaction, o?: { accounts?: { addresses: string[] } }) => {
    if (!tx.message.staticAccountKeys[0]!.equals(creator.publicKey)) return kit(tx, o);
    const t = new Transaction({ feePayer: creator.publicKey, recentBlockhash: w.svm.latestBlockhash() }).add(...Transaction.populate(tx.message as never, []).instructions); t.sign(creator);
    const r = w.svm.simulateTransaction(getTransactionDecoder().decode(t.serialize()) as never), ok = typeof r.postAccounts === "function";
    if (!ok) { const text = String(r.toString?.() ?? r), m = /InstructionError\((\d+), Custom\((\d+)\)\)/.exec(text); return { value: { err: m ? { InstructionError: [Number(m[1]), { Custom: Number(m[2]) }] } : text.slice(0, 300), logs: [], accounts: null } }; }
    const after = r.postAccounts() as { address: string; data: Uint8Array }[];
    return { value: { err: null, logs: [], accounts: o?.accounts?.addresses.map((k) => { const a = after.find((y) => y.address === k); return a ? { data: [Buffer.from(a.data).toString("base64"), "base64"] } : null; }) ?? null } };
  };
  const purse = () => { const a = getAssociatedTokenAddressSync(w.mint.publicKey, creator.publicKey); return w.exists(a) ? (w.tokens(a) as bigint) : 0n; };
  const read = async () => { invalidateReads(); forgetScans(); return readLiquidity(ctx, { cfgAddress: x.keys.cfg, wallet: creator.publicKey }); };
  /** the creator's press of "Withdraw" with all of the vault */
  const press = async () => {
    const st = await read(), all = st.book!.capital, had = purse(), sent = net.sent; net.send = deliver(w, [creator]);
    const r = await withdrawPress({ ctx, wallet: walletOf(creator.publicKey), sleep: async () => {} }, { cfgAddress: x.keys.cfg, amount: all });
    return { st, all, kind: r.kind as string, came: purse() - had, sent: net.sent - sent };
  };
  /** the programs' own answer to the withdrawal, whatever the page offers */
  const bare = async () => {
    const st = await read(), p = await planLpWithdraw(ctx, { owner: creator.publicKey, st, amount: st.book!.capital }); let code: unknown;
    const ok = deliver(w, [creator], (c) => { code = c; })(p.instructions, p.signers).ok; return { ok, code: Number(code) };
  };
  const notice = async () => { w.send([noticeIx(w.addons.riskController, { cfg: x.keys.cfg, creator: creator.publicKey })], [creator]).must(); return (await read()).lock!.end!; };
  /** the chain's clock is at `unix` (seconds); no slot passes, so no price gets older */
  const at = (unix: bigint) => { (w as any).start.time += unix - (w.time as bigint); w.warp(0n); expect(w.time).toBe(unix); };
  const endIt = async () => { invalidateReads(); forgetScans(); net.send = deliver(w, [creator]); try { await runPlan({ ctx, wallet: walletOf(creator.publicKey), sleep: async () => {} }, "x", () => planEndMarket(ctx, { cfgAddress: x.keys.cfg, wallet: creator.publicKey })); return "sent"; } catch (e) { return whyNot(e); } };
  return { ...s, read, press, bare, notice, at, endIt };
}
/** nothing is offered, nothing is sent, and the programs refuse it too */
async function held(t: Awaited<ReturnType<typeof world>>, said: RegExp) {
  const p = await t.press(); expect([p.kind, p.sent, p.came]).toEqual(["refused", 0, 0n]); expect(lpWays(p.st)).toEqual([]); expect(lockLine(p.st)).toMatch(said);
  expect(await t.bare()).toEqual({ ok: false, code: 1056 });
}
async function out(t: Awaited<ReturnType<typeof world>>) {
  const p = await t.press(); expect(lpWays(p.st)).toEqual(["withdraw"]); expect(p.kind).toBe("sent"); expect(p.all).toBeGreaterThan(49_000n * U); expect(p.came).toBe(p.all);
}
afterEach(() => { vi.restoreAllMocks(); invalidateReads(); forgetScans(); });

describe.skipIf(!SDK)("the creator's way out of a locked pool", () => {
  it("nobody has a position: nothing leaves without a notice or before its date, and all of it does from the date on", async () => {
    const t = await world();
    await held(t, /^Locked: .* 7 days after you give public notice\.$/);
    const end = await t.notice(); await held(t, /^Notice given\. /);
    t.at(end - 1n); await held(t, /^Notice given\. /);
    t.at(end); await out(t);
  }, 240_000);
  it("the price stops for good and one trader never comes back: after the date the page offers to end the market, and then all of it comes out", async () => {
    const t = await world(); await sitDown(t, 5n * U, U / 20n); t.at(await t.notice()); t.w.warp(DAY + 20_000n);
    const dead = await t.read(); expect(dead.end).toBe(0n); expect(lpWays(dead)).toContain("end");
    expect(await t.endIt()).toBe("sent"); expect(t.w.market(t.x.market).status).toBe(STATUS.WINDDOWN); await out(t);
  }, 240_000);
  it("a market that somebody ended, with no notice yet: nothing leaves until 7 days after one", async () => {
    const t = await world(); await sitDown(t, 5n * U, U / 20n); t.w.warp(DAY / 24n); t.w.send([startWindDown(t.w.programs.percolator, { market: t.x.market })]).must();
    await held(t, /^Locked: /);
    const end = await t.notice(); t.at(end - 1n); await held(t, /^Notice given\. /);
    t.at(end); await out(t);
  }, 240_000);
});
