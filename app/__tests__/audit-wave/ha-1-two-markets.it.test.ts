// @vitest-environment node
/** A Pyth market lies in an OPEN dex, where any wallet may have a Core account of its own and trade with another one directly (Core op Trade). Two accounts of a stranger, whose FIRST place
 * is a market of their own, hold a tiny long and short in the creator's market in their second place. One trader of the pool stays away, the price stops for more than a day. CONTROL: the same without the stranger's trade. */
import { afterEach, describe, expect, it, vi } from "vitest";
const net = vi.hoisted(() => ({ send: null as null | ((ixs: unknown[], signers: unknown[]) => { ok: boolean; code?: unknown }) }));
vi.mock("@/lib/tx", async (o) => ({ ...(await o<object>()), sendTx: async (a: { instructions: unknown[]; signers?: unknown[] }) => { const r = net.send!(a.instructions, a.signers ?? []); if (!r.ok) throw new Error(`custom program error: 0x${Number(r.code).toString(16)}`); return "sig"; } }));
import { Transaction, type VersionedTransaction } from "@solana/web3.js";
import { getTransactionDecoder } from "@solana/kit";
import { clearDeadLeg, refreshPortfolio, trade, type Portfolio } from "@percolator/lean";
import { runPlan } from "@/lib/engine/addons/context";
import { planEndMarket } from "@/lib/engine/addons/seat/plans";
import { readCrowd, wayOf } from "@/lib/engine/addons/held";
import { lpWays, planSettleOthers, readLiquidity, withdrawPress } from "@/lib/engine/addons/views/lp-withdraw";
import { invalidateReads } from "@/lib/engine/poll";
import { forgetScans } from "@/lib/engine/scan";
import { SDK, U, deliver, realWorld, sitDown, walletOf, movedOn } from "../engine/addons/real-world";
const say = (t: string) => process.stderr.write(`${t}\n`);
afterEach(() => { vi.restoreAllMocks(); invalidateReads(); forgetScans(); });
type Kind = "nobody" | "stranger, first place" | "stranger, second place" | "trader in two markets, this one second" | "trader in two markets, this one first";
describe.skipIf(!SDK)("a stranger's direct Core position in the creator's market (open dex)", () => {
  for (const ending of [false, true]) for (const moved of [false, true]) for (const kind of ["nobody", "stranger, first place", "stranger, second place", "trader in two markets, this one first", "trader in two markets, this one second"] as Kind[]) { if (moved && !kind.includes("second")) continue;
    const name = `${kind}${ending ? ", market ending" : ""}${moved ? ", page after the move" : ""}`;
    it(name, async () => {
      const s = await realWorld("verified", 100n * U), { w, x } = s, core = w.programs.percolator, ctx = moved ? movedOn(s.ctx) : s.ctx, me = x.creator.publicKey, cfg = x.keys.cfg; vi.spyOn(Date, "now").mockImplementation(() => Number(w.time) * 1000);
      (s.conn as unknown as Record<string, unknown>).simulateTransaction = async (tx: VersionedTransaction, o?: { accounts?: { addresses: string[] } }) => {
        const t = new Transaction({ feePayer: me, recentBlockhash: w.svm.latestBlockhash() }).add(...Transaction.populate(tx.message as never, []).instructions); t.sign(x.creator);
        const r = w.svm.simulateTransaction(getTransactionDecoder().decode(t.serialize()) as never); if (typeof r.postAccounts !== "function") { const text = String(r.toString?.() ?? r), m = /InstructionError\((\d+), Custom\((\d+)\)\)/.exec(text); return { value: { err: m ? { InstructionError: [Number(m[1]), { Custom: Number(m[2]) }] } : text.slice(0, 300), logs: [], accounts: null } }; }
        const after = r.postAccounts() as { address: string; data: Uint8Array }[]; return { value: { err: null, logs: [], accounts: o?.accounts?.addresses.map((k) => { const q = after.find((y) => y.address === k); return q ? { data: [Buffer.from(q.data).toString("base64"), "base64"] } : null; }) ?? null } };
      };
      await sitDown(s, 2_000n * U, 5n * U, true); const people: { portfolio: never }[] = [], X = kind !== "nobody" && kind !== "stranger, first place" ? w.addMarket("X", {}, 100n * U) : null;
      const legs = (k: unknown) => (w.portfolio(k) as Portfolio).legs, id = (m: unknown): bigint => w.market(m).marketId;
      if (kind !== "nobody") {
        const a = await w.trader(1_000n * U), b = await w.trader(1_000n * U); people.push(a, b);
        const fresh = () => { w.post(x, w.market(x.market).markPrice); w.crank(x).must(); if (X) w.price(X, 100n * U); };
        const inX = (own: boolean) => { fresh(); const o = [{ market: X.key as never, qty: U / 100n }, ...(own ? [{ market: x.market as never, qty: 0n }] : [])].sort((p, q) => (id(p.market) < id(q.market) ? -1 : 1)); w.send([trade(core, { dex: w.dex.publicKey, buyerPortfolio: a.portfolio, sellerPortfolio: b.portfolio, buyer: a.kp.publicKey, seller: b.kp.publicKey, orders: o })], [a.kp, b.kp]).must(); };
        if (kind.startsWith("stranger")) {
          if (X) inX(false); fresh(); const o = [...(X ? [{ market: X.key as never, qty: 0n }] : []), { market: x.market as never, qty: U / 100n }].sort((p, q) => (id(p.market) < id(q.market) ? -1 : 1));
          w.send([trade(core, { dex: w.dex.publicKey, buyerPortfolio: a.portfolio, sellerPortfolio: b.portfolio, buyer: a.kp.publicKey, seller: b.kp.publicKey, orders: o })], [a.kp, b.kp]).must();
        } else {
          const withPool = () => { fresh(); const o = [{ market: x.market as never, qty: U }, ...(legs(a.portfolio).length ? [{ market: X.key as never, qty: 0n }] : [])].sort((p, q) => (id(p.market) < id(q.market) ? -1 : 1)); w.send([trade(core, { dex: w.dex.publicKey, buyerPortfolio: a.portfolio, sellerPortfolio: b.portfolio, buyer: a.kp.publicKey, seller: b.kp.publicKey, orders: o })], [a.kp, b.kp]).must(); };
          if (kind.endsWith("first")) { withPool(); inX(true); } else { inX(false); withPool(); }
        }
        say(`${name}: places of A: ${legs(a.portfolio).map((l) => `${l.index}${l.market.equals(x.market) ? "=this market" : "=other"} ${l.rawBasis}`).join(", ")}; positions in the market ${w.market(x.market).activeLegs}`);
      }
      w.warp(226_000n); const { startWindDown } = await import("@percolator/lean"); if (ending) w.send([startWindDown(core, { market: x.market })]).must();
      const refused: unknown[] = [], d = { ctx, wallet: walletOf(me), sleep: async () => {} } as never, log: string[] = []; net.send = deliver(w, [x.creator], (c) => refused.push(c)) as never;
      for (let i = 0; i < 8; i++) {
        invalidateReads(); forgetScans(); const st = await readLiquidity(ctx, { cfgAddress: cfg, wallet: me }), steps = lpWays(st); log.push(`status ${st.status} by ${st.by} left ${st.left} end ${st.end} offers [${steps}] ${st.book?.capital}`);
        const step = steps[0]; if (!step) { w.warp(150n); if (i > 1) break; continue; }
        if (step === "withdraw") { const r = await withdrawPress(d, { cfgAddress: cfg, amount: st.book!.capital }); log.push(`withdraw: ${r.kind} ${"text" in r ? (r as { text: string }).text : ""}`); if (r.kind === "sent") break; w.warp(150n); }
        else await runPlan(d, step, () => (step === "end" ? planEndMarket(ctx, { cfgAddress: cfg, wallet: me }) : planSettleOthers(ctx, { cfgAddress: cfg, wallet: me }))).then(() => log.push(`${step}: sent`), (e: Error) => { log.push(`${step}: ${e.message} ${refused.join()}`); });
      }
      const c = await readCrowd({ ...ctx } as never, x.keys).catch((e: Error) => e.message), way = typeof c === "string" ? c : `whole ${c.whole}, ${c.books.length} accounts, by ${wayOf(c, x.keys.lpPortfolio)?.by}`, stays = w.portfolio(x.keys.lpPortfolio).capital;
      // afterwards an outsider with the open instructions, each account with ALL its markets
      if (w.market(x.market).status === 0) w.send([startWindDown(core, { market: x.market })]); const all = [...new Map((await s.conn.getProgramAccounts(core, { filters: [{ dataSize: 904 }] })).map((q) => [q.pubkey.toBase58(), q.pubkey])).values()], did: string[] = [];
      if (stays > 0n) { if (X) w.price(X, 100n * U); for (const k of all) { const l = legs(k); if (!l.some((q) => q.market.equals(x.market) && q.rawBasis > 0n)) continue; const r = w.send([refreshPortfolio(core, { dex: w.dex.publicKey, portfolio: k, markets: l.map((q) => q.market).sort((p, q) => (id(p) < id(q) ? -1 : 1)) }), clearDeadLeg(core, { market: x.market, portfolio: k })]); did.push(r.ok ? "cleared" : `refused ${r.code}`); }
        invalidateReads(); forgetScans(); const st = await readLiquidity(ctx, { cfgAddress: cfg, wallet: me }), r = await withdrawPress(d, { cfgAddress: cfg, amount: st.book!.capital }); did.push(`then the app's own Withdraw: ${r.kind}, left ${w.portfolio(x.keys.lpPortfolio).capital}`); }
      say(`== ${name}: ${stays} stays in | ${way}${did.length ? ` | OUTSIDER: ${did.join(", ")}` : ""}\n   ${log.join("\n   ")}`); expect(stays).toBe(0n);
    }, 120_000); }
});
