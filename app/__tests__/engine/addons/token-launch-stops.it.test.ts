// @vitest-environment node
/**
 * A launch that is interrupted, on real programs (local chain; run like token-launch-local.it.test.ts, TOKENS = one token whose feed runs already). A page that is closed is an error
 * thrown inside the flow: nothing after it runs, and what was sent stays on the chain. The rule everywhere: the creator's USDC goes in once, or not at all.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { MODULE_INS_RECEIPT_SIZE, depositBuffer, insDeposit, insInitPool, companions } from "@percolator/lean";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { BUFFER_MADE, BUFFER_SPOILT } from "@/lib/engine/addons/token-launch/flow";
import { tokenLaunchEnv } from "@/lib/engine/addons/token-launch/plans";
import { DEFAULT_BUFFER, launchTokenFlow, readTokenLaunch, U, unfinishedHere, ELSEWHERE, UNKNOWN_FIRST, pendingLaunches, type TokenLaunchDeps, type TokenStage } from "@/lib/engine/addons/token-launch";
import { memoryLaunchStore } from "@/lib/engine/addons/launcher";
import { HERE, later, localChain, say, type LocalChain, type LocalUser } from "./local-chain";

const MINT = (process.env.TOKENS ?? "Ce2gx9KGXJ6C9Mp5b5x1sn9Mg87JwEbrQby4Zqo3pump").split(",")[0]!, PUMP = "pumpCmXqMfrsAkQ5r49WcJnRayYRqmXz6ae8H7H9Dfn";
const choices = { spreadBps: 150n, lpAmount: 1_000n * U, bufAmount: DEFAULT_BUFFER }, IN = 1_000n * U + DEFAULT_BUFFER, HAS = 5_000n * U;
class Closed extends Error {}
const args = (resume?: PublicKey) => ({ mint: MINT, symbol: "T", choices, ...(resume ? { resume } : {}) });

describe.skipIf(!HERE)("a launch that stops on the way", () => {
  let c: LocalChain; beforeAll(async () => { c = await localChain(); }, 60_000);
  const closedAt = (u: LocalUser, at: TokenStage): TokenLaunchDeps => ({ ...u.d, onStage: (s) => { if (s === at) throw new Closed(s); } });
  /** one approval per transaction: a wallet that cannot sign several together */
  const single = (u: LocalUser): TokenLaunchDeps => ({ ...u.d, wallet: { ...u.wallet, signAllTransactions: undefined } });
  const left = (u: LocalUser) => unfinishedHere({ ctx: c.ctx, store: u.store, creator: u.kp.publicKey });
  const finished = async (u: LocalUser, record: string, spent = IN) => {
    expect(await u.bal()).toBe(HAS - spent); expect(await left(u)).toEqual([]);
    const n = u.approvals.length; expect((await launchTokenFlow(u.d, args(new PublicKey(record)))).signatures).toEqual([]); expect(u.approvals).toHaveLength(n); // pressing again costs nothing
  };

  it.concurrent("closed before the market: nothing was paid, nothing is unfinished", async () => {
    for (const at of ["check", "feed", "market"] as const) { const u = await c.user(); await expect(launchTokenFlow(closedAt(u, at), args())).rejects.toThrow(Closed); expect(await u.bal()).toBe(HAS); expect(u.approvals).toEqual([]); expect(await left(u)).toEqual([]); }
  }, 90_000);

  it.concurrent("closed between the market and its price: the same browser finishes it, another one says where", async () => {
    for (const d of [(u: LocalUser) => u.d, single]) {
      const u = await c.user(), base = d(u);
      await expect(launchTokenFlow({ ...base, onStage: (s) => { if (s === "price") throw new Closed(s); } }, args())).rejects.toThrow(Closed);
      const [p] = await left(u); expect(p!.state.stage).toBe("market"); expect(await u.bal()).toBe(HAS);
      const record = new PublicKey(p!.launch.record), n = u.approvals.length;
      await expect(launchTokenFlow({ ...base, store: memoryLaunchStore() }, args(record))).rejects.toThrow(ELSEWHERE); expect(u.approvals).toHaveLength(n);
      const r = await launchTokenFlow(base, args(record)); expect(r.record).toBe(p!.launch.record); say(`finished from "market", approvals ${JSON.stringify(u.approvals)}`);
      await finished(u, r.record);
    }
  }, 120_000);

  it.concurrent("closed between the price and the opening: any browser of this wallet finishes it, and the buffer is not paid twice", async () => {
    for (const elsewhere of [false, true]) {
      const u = await c.user(); await expect(launchTokenFlow(closedAt(u, "open"), args())).rejects.toThrow(Closed);
      const [p] = await left(u); expect(p!.state.stage).toBe("priced"); expect(await u.bal()).toBe(HAS - DEFAULT_BUFFER);
      const r = await launchTokenFlow(elsewhere ? { ...u.d, store: memoryLaunchStore() } : u.d, args(new PublicKey(p!.launch.record)));
      say(`finished from "priced", approvals ${JSON.stringify(u.approvals)}`); await finished(u, r.record);
    }
  }, 120_000);

  it.concurrent("somebody else cannot finish it, or have it called their own", async () => {
    const u = await c.user(), x = await c.user(); await expect(launchTokenFlow(closedAt(u, "price"), args())).rejects.toThrow(Closed);
    const record = new PublicKey((await left(u))[0]!.launch.record);
    await expect(launchTokenFlow(x.d, args(record))).rejects.toThrow("not started here by this wallet"); expect(x.approvals).toEqual([]);
  }, 60_000);

  it.concurrent("a stranger is quicker with the accounts anybody may make: some lamports at the relay's address, the market's buffer pool", async () => {
    const strike = async (u: LocalUser, gift = 0n) => {
      const st = (await left(u))[0]!.state, env = await tokenLaunchEnv(c.ctx);
      await sendAndConfirmTransaction(c.conn, new Transaction().add(SystemProgram.transfer({ fromPubkey: c.funder.publicKey, toPubkey: st.relay!, lamports: await c.conn.getMinimumBalanceForRentExemption(0) }),
        insInitPool(env.insuranceModule, { payer: c.funder.publicKey, market: st.market!, dex: env.dex, quoteMint: env.quoteMint, percolatorProgram: env.percolator, cooldownSlots: env.cfg.bufCooldown, withdrawDelaySlots: env.cfg.bufDelay, poolKind: 1 })), [c.funder], { commitment: "confirmed" });
      if (!gift) return;
      const x = await c.user(), receipt = Keypair.generate(), sourceToken = getAssociatedTokenAddressSync(env.quoteMint, x.kp.publicKey), on = { dex: env.dex, mint: env.quoteMint, vault: env.vault, market: st.market! };
      await sendAndConfirmTransaction(c.conn, new Transaction().add(
        SystemProgram.createAccount({ fromPubkey: x.kp.publicKey, newAccountPubkey: receipt.publicKey, lamports: await c.conn.getMinimumBalanceForRentExemption(MODULE_INS_RECEIPT_SIZE), space: MODULE_INS_RECEIPT_SIZE, programId: env.insuranceModule }),
        insDeposit(env.insuranceModule, { ...on, pool: companions.launcher.deriveBufferPool(env.insuranceModule, st.market!, env.cfg.bufCooldown, env.cfg.bufDelay)[0], receipt: receipt.publicKey, owner: x.kp.publicKey, percolatorProgram: env.percolator, sourceToken, amount: 1_001n, minShares: 0n, freshReceipt: true }),
        depositBuffer(env.percolator, { ...on, depositor: x.kp.publicKey, sourceToken, amount: gift })), [x.kp, receipt], { commitment: "confirmed" });
    };
    // between two visits
    const u = await c.user(); await expect(launchTokenFlow(closedAt(u, "price"), args())).rejects.toThrow(Closed); await strike(u);
    await finished(u, (await launchTokenFlow(u.d, args(new PublicKey((await left(u))[0]!.launch.record)))).record);
    // with a deposit and a small present: harmless while the creator's shares are enough to earn fees, and refused before the wallet opens when they are not
    const w = await c.user(); await expect(launchTokenFlow(closedAt(w, "price"), args())).rejects.toThrow(Closed); await strike(w, 10_000n);
    await finished(w, (await launchTokenFlow(w.d, args(new PublicKey((await left(w))[0]!.launch.record)))).record);
    const y = await c.user(); await expect(launchTokenFlow(closedAt(y, "price"), args())).rejects.toThrow(Closed); await strike(y, 2n * U); const n = y.approvals.length;
    await expect(launchTokenFlow(y.d, args(new PublicKey((await left(y))[0]!.launch.record)))).rejects.toThrow(BUFFER_SPOILT); expect(y.approvals).toHaveLength(n); expect(await y.bal()).toBe(HAS);
    await launchTokenFlow(y.d, args()); expect(await y.bal()).toBe(HAS - IN); // a new one
    // within one press: the market is in, the signed price step is about to go out
    const v = await c.user(), conn = c.ctx.conn; let sent = 0;
    const slow = new Proxy(conn, { get: (o, k) => { const f = Reflect.get(o, k, o) as unknown; if (typeof f !== "function") return f;
      if (k === "sendRawTransaction") return async (...a: Parameters<Connection["sendRawTransaction"]>) => { if (++sent === 2) await strike(v); return conn.sendRawTransaction(...a); };
      return (f as (...a: unknown[]) => unknown).bind(o); } });
    const e = await launchTokenFlow({ ...v.d, ctx: { ...c.ctx, conn: slow } }, args()).then(() => null, (x: Error) => x); say(`stranger within the press: ${e?.message}`);
    expect(e?.message).toBe(BUFFER_MADE); expect(await v.bal()).toBe(HAS);
    await finished(v, (await launchTokenFlow(v.d, args(new PublicKey((await left(v))[0]!.launch.record)))).record);
  }, 150_000);

  it.concurrent("the wallet says no: at the first window nothing is left behind; at a later one the launch waits to be finished", async () => {
    const u = await c.user(), no = async () => { throw new Error("User rejected the request."); };
    await expect(launchTokenFlow({ ...u.d, wallet: { ...u.wallet, signTransaction: no, signAllTransactions: no } }, args())).rejects.toThrow(/reject/i);
    expect(await left(u)).toEqual([]); expect(await u.bal()).toBe(HAS);
    let k = 0; const second = { ...u.wallet, signAllTransactions: undefined, signTransaction: async (t: Transaction) => (++k === 2 ? no() : u.wallet.signTransaction(t)) };
    await expect(launchTokenFlow({ ...u.d, wallet: second }, args())).rejects.toThrow(/reject/i);
    const [p] = await left(u); expect(p!.state.stage).toBe("market"); expect(await u.bal()).toBe(HAS);
    await finished(u, (await launchTokenFlow(u.d, args(new PublicKey(p!.launch.record)))).record);
  }, 90_000);

  it.concurrent("the network took the first transaction and the answer was lost: no second market", async () => {
    const u = await c.user(), conn = c.ctx.conn; let sent = 0;
    // the node takes it and the connection breaks; every question about it fails for a while
    const deaf = new Proxy(conn, { get: (o, k) => { const f = Reflect.get(o, k, o) as unknown; if (typeof f !== "function") return f;
      if (k === "sendRawTransaction") return async (...a: Parameters<Connection["sendRawTransaction"]>) => { sent++; await conn.sendRawTransaction(...a); throw new Error("fetch failed"); };
      return (f as (...a: unknown[]) => unknown).bind(o); } });
    const first = await launchTokenFlow({ ...u.d, ctx: { ...c.ctx, conn: deaf } }, args()).then((r) => ({ r }), (e: Error) => ({ e }));
    say(`lost answer: ${"e" in first ? first.e.message : "went through"}, sent ${sent}`);
    await later(3_000);
    const open = await left(u), store = pendingLaunches(u.store, c.ctx.dep.launcher!.cfg, u.kp.publicKey);
    if ("r" in first) return finished(u, first.r.record);
    expect(open).toHaveLength(1); expect(store).toHaveLength(1); expect(["market", "priced"]).toContain(open[0]!.state.stage);
    await finished(u, (await launchTokenFlow(u.d, args(new PublicKey(open[0]!.launch.record)))).record);
  }, 120_000);

  it.concurrent("not known whether the first transaction arrived: nothing new is sent until it is; then it is forgotten", async () => {
    const u = await c.user(), conn = c.ctx.conn;
    const hole = new Proxy(conn, { get: (o, k) => { const f = Reflect.get(o, k, o) as unknown; if (typeof f !== "function") return f;
      if (k === "sendRawTransaction") return async () => { throw new Error("this transaction may still land"); };
      return (f as (...a: unknown[]) => unknown).bind(o); } });
    await expect(launchTokenFlow({ ...u.d, ctx: { ...c.ctx, conn: hole } }, args())).rejects.toThrow(UNKNOWN_FIRST);
    const n = u.approvals.length, [p] = await left(u); expect(p!.unsure).toBe(true);
    await expect(launchTokenFlow(u.d, args())).rejects.toThrow(UNKNOWN_FIRST); await expect(launchTokenFlow(u.d, args(new PublicKey(p!.launch.record)))).rejects.toThrow(UNKNOWN_FIRST); expect(u.approvals).toHaveLength(n);
    // its last block passes (150 blocks): the note goes, and a new press makes the one market
    for (let i = 0; (await left(u)).length && i < 60; i++) await later(2_000);
    expect(await left(u)).toEqual([]); await finished(u, (await launchTokenFlow(u.d, args())).record);
  }, 200_000);

  it.concurrent("two people launch one token at once: two markets on one feed; two tabs of one wallet finish one launch once", async () => {
    const [a, b] = await Promise.all([c.user(), c.user()]), [ra, rb] = await Promise.all([a, b].map((u) => launchTokenFlow(u.d, args())));
    expect(ra!.market).not.toBe(rb!.market); await finished(a, ra!.record); await finished(b, rb!.record);
    const [sa, sb] = await Promise.all([ra!, rb!].map((r, i) => readTokenLaunch(c.ctx, [a, b][i]!.kp.publicKey, new PublicKey(r.record)))); expect(sa!.feed!.equals(sb!.feed!)).toBe(true);
    for (const at of ["price", "open"] as const) {
      const u = await c.user(); await expect(launchTokenFlow(closedAt(u, at), args())).rejects.toThrow(Closed);
      const record = new PublicKey((await left(u))[0]!.launch.record), both = await Promise.allSettled([launchTokenFlow(u.d, args(record)), launchTokenFlow(u.d, args(record))]);
      say(`two tabs from "${at}": ${both.map((x) => (x.status === "fulfilled" ? "done" : (x.reason as Error).message)).join(" | ")}`);
      if (!both.some((x) => x.status === "fulfilled")) await launchTokenFlow(u.d, args(record));
      await finished(u, record.toBase58());
    }
  }, 150_000);

  it.concurrent("a token that is not safe to list: one sentence, before any approval", async () => {
    const u = await c.user(), e = await launchTokenFlow(u.d, { ...args(), mint: PUMP }).then(() => null, (x: Error) => x);
    say(`refused: ${e?.message}`); expect(e?.name).toBe("TokenRefused"); expect(u.approvals).toEqual([]); expect(u.store.get(`x`)).toBeNull(); expect(await u.bal()).toBe(HAS);
  }, 60_000);

  it.concurrent("too little money: said before any approval", async () => {
    for (const [usdc, sol, says] of [[100n * U, 200_000_000, "You need 1,200 USDC"], [HAS, 9_000_000, "SOL"]] as const) { const u = await c.user(usdc, sol); await expect(launchTokenFlow(u.d, args())).rejects.toThrow(says); expect(u.approvals).toEqual([]); }
  }, 60_000);
});
