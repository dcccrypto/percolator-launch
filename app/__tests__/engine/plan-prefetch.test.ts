// @vitest-environment node
/** ux-speed-1223: a plan (open / close / withdraw / deposit) reads the accounts its builder needs in ONE batch first. The instructions must be exactly those of the plain path. */
import { createAssociatedTokenAccountIdempotentInstruction } from "@solana/spl-token";
import { describe, it, expect } from "vitest";
import { parseMarket } from "@percolator/lean";
import { LeanAdapter } from "@/lib/engine/lean";
import { openLimitPrice } from "@/lib/engine/flows";
import { prefetchedConnection } from "@/lib/engine/addons/views/batch";
import { Keypair, type Connection, type PublicKey } from "@solana/web3.js";
import { FixtureConnection } from "./helpers/fixture-connection";
import { rewriteDeployment, rewriteFixture } from "./helpers/rewrite-chain";

const deployment = rewriteDeployment();
const fx = rewriteFixture();

/** byte offset of a u64 value inside an account (the first match) */
function findU64(buf: Buffer, v: bigint): number { for (let i = 0; i + 8 <= buf.length; i++) if (buf.readBigUInt64LE(i) === v) return i; return -1; }
/** the fixture chain, counting every read by method */
function counted() {
  const fc = new FixtureConnection(fx), calls: string[] = [];
  const conn = new Proxy(fc, { get: (t, p, r) => { const v = Reflect.get(t, p, r); return typeof v === "function" && typeof p === "string" && /^get/.test(p) ? (...a: unknown[]) => { calls.push(p); return (v as (...x: unknown[]) => unknown).apply(t, a); } : v; } });
  return { conn: conn as unknown as Connection, calls };
}
const ser = (ixs: { programId: PublicKey; keys: { pubkey: PublicKey; isSigner: boolean; isWritable: boolean }[]; data: Uint8Array }[]) =>
  ixs.map((i) => ({ p: i.programId.toBase58(), d: Buffer.from(i.data).toString("hex"), k: i.keys.map((k) => `${k.pubkey.toBase58()}${k.isSigner ? "s" : ""}${k.isWritable ? "w" : ""}`) }));

describe("plans read their accounts in one batch", () => {
  const plain = new LeanAdapter(new FixtureConnection(fx).asConnection(), deployment);
  it("open: same instructions as the plain client, far fewer single reads, the batch comes first", async () => {
    const rows = await plain.client.findPortfolios();
    const holder = rows.find((r) => r.data.legs.some((l) => l.sideName === "long" && l.rawBasis > 0n && plain.client.symbolOf(l.market) === "ETH"))!;
    const args = { owner: holder.data.owner, account: holder.address, marketId: "ETH", side: "long" as const, size: 1_000_000n };
    const want = await plain.client.openPosition({ portfolio: args.account, taker: args.owner, symbol: "ETH", side: "long", qty: 1_000_000n, maxSlippageBps: undefined });
    const base = counted(); const plainCalls = new LeanAdapter(base.conn, deployment);
    await plainCalls.client.openPosition({ portfolio: args.account, taker: args.owner, symbol: "ETH", side: "long", qty: 1_000_000n, maxSlippageBps: undefined });
    const { conn, calls } = counted();
    const a = new LeanAdapter(conn, deployment);
    await a.planOpen(args);                       // first plan: learns the AMM's LP portfolio
    calls.length = 0;
    const p2 = await a.planOpen(args);             // later plans: one batched read, then the builder's own reads are answered from it
    expect(ser(p2.instructions)).toEqual(ser(want));
    expect(calls[0]).toBe("getMultipleAccountsInfo");
    const singles = calls.filter((c) => c === "getAccountInfo").length;
    expect(singles).toBeLessThan(base.calls.filter((c) => c === "getAccountInfo").length);
    expect(calls.filter((c) => c === "getMultipleAccountsInfo").length).toBeLessThanOrEqual(2);
    // the accounts every plan needs are NOT read one by one on a later plan: dex, the taker's portfolio, the market, the AMM ctx
    const seenKeys: string[] = [];
    const spy = new Proxy(new FixtureConnection(fx), { get: (t, pr, r) => (pr === "getAccountInfo" ? async (k: PublicKey) => { seenKeys.push(k.toBase58()); return t.getAccountInfo(k); } : Reflect.get(t, pr, r)) });
    const b = new LeanAdapter(spy as unknown as Connection, deployment);
    await b.planOpen(args); seenKeys.length = 0; await b.planOpen(args);
    for (const k of [deployment.dex, args.account, deployment.markets.ETH.market, deployment.maker!.ctx, deployment.maker!.portfolio]) expect(seenKeys).not.toContain(k.toBase58());
  });
  it("deposit and withdraw read the dex and the portfolio from the batch, not one by one", async () => {
    const holder = (await plain.client.findPortfolios())[0];
    const seenKeys: string[] = [];
    const spy = new Proxy(new FixtureConnection(fx), { get: (t, pr, r) => (pr === "getAccountInfo" ? async (k: PublicKey) => { seenKeys.push(k.toBase58()); return t.getAccountInfo(k); } : Reflect.get(t, pr, r)) });
    const a = new LeanAdapter(spy as unknown as Connection, deployment);
    const dest = await a.quoteTokenAccount(holder.data.owner);
    await a.planDeposit({ owner: holder.data.owner, account: holder.address, sourceToken: dest, amount: 5n });
    expect(seenKeys).not.toContain(deployment.dex.toBase58());
    seenKeys.length = 0;
    await a.planWithdraw({ owner: holder.data.owner, account: holder.address, destToken: dest }); // no amount: "everything free" reads the portfolio
    expect(seenKeys).not.toContain(holder.address.toBase58());
    expect(seenKeys).not.toContain(deployment.dex.toBase58());
  });
  it("every plan reads the chain afresh: a market whose mark moved between two plans gives the new limit price, a changed portfolio the new close size", async () => {
    const fxm = rewriteFixture();
    const holder = (await plain.client.findPortfolios()).find((r) => r.data.legs.some((l) => l.sideName === "long" && l.rawBasis > 0n && plain.client.symbolOf(l.market) === "ETH"))!;
    const a = new LeanAdapter(new FixtureConnection(fxm).asConnection(), deployment);
    const args = { owner: holder.data.owner, account: holder.address, marketId: "ETH", side: "long" as const, size: 1_000_000n, maxSlippageBps: 50n };
    const p1 = await a.planOpen(args);
    // the chain moves: the ETH market's mark price goes up 10% (same slab, new bytes); a plan made afterwards must see it
    const mk = fxm.accounts.find((x) => x.address === deployment.markets.ETH.market.toBase58())!;
    const m0 = parseMarket(Buffer.from(mk.b64, "base64")), buf = Buffer.from(mk.b64, "base64");
    const off = findU64(buf, m0.markPrice); expect(off).toBeGreaterThanOrEqual(0);
    buf.writeBigUInt64LE((m0.markPrice * 110n) / 100n, off); mk.b64 = buf.toString("base64");
    const p2 = await a.planOpen(args);
    expect(p2.limitPrice!).toBeGreaterThan(p1.limitPrice!);
    expect(p2.limitPrice).toBe(openLimitPrice((m0.markPrice * 110n) / 100n, "long", 50n)); // no spread in the fixture: the quote is the mark
  });
  it("close, withdraw and deposit: identical instructions to the plain client", async () => {
    const rows = await plain.client.findPortfolios();
    const holder = rows.find((r) => r.data.legs.some((l) => l.sideName === "long" && l.rawBasis > 0n && plain.client.symbolOf(l.market) === "ETH"))!;
    const { conn } = counted(); const a = new LeanAdapter(conn, deployment);
    const acct = (await a.findAccount(holder.data.owner))!;
    const size = acct.positions.find((p) => p.symbol === "ETH")!.closeSize!;
    const wantClose = await plain.client.closePosition({ portfolio: holder.address, taker: holder.data.owner, symbol: "ETH", qty: size, maxSlippageBps: undefined });
    expect(ser((await a.planClose({ owner: holder.data.owner, account: holder.address, marketId: "ETH", size })).instructions)).toEqual(ser(wantClose));
    const dest = await a.quoteTokenAccount(holder.data.owner);
    const wantW = await plain.client.withdraw({ portfolio: holder.address, owner: holder.data.owner, destToken: dest, amount: 1n });
    const [usdc, ...rest] = (await a.planWithdraw({ owner: holder.data.owner, account: holder.address, destToken: dest, amount: 1n })).instructions;
    expect(ser(rest)).toEqual(ser(wantW)); expect(ser([usdc])).toEqual(ser([createAssociatedTokenAccountIdempotentInstruction(holder.data.owner, dest, holder.data.owner, deployment.quoteMint)])); // the wallet may have closed its USDC account
    const wantD = await plain.client.deposit({ portfolio: holder.address, depositor: holder.data.owner, sourceToken: dest, amount: 5n });
    expect(ser((await a.planDeposit({ owner: holder.data.owner, account: holder.address, sourceToken: dest, amount: 5n })).instructions)).toEqual(ser(wantD));
  });
  it("a failing batch is not an error: the plan still builds from plain reads", async () => {
    const holder = (await plain.client.findPortfolios()).find((r) => r.data.legs.some((l) => l.rawBasis > 0n))!;
    const fc = new FixtureConnection(fx);
    const flaky = new Proxy(fc, { get: (t, p, r) => (p === "getMultipleAccountsInfo" ? async () => { throw new Error("429"); } : Reflect.get(t, p, r)) });
    const a = new LeanAdapter(flaky as unknown as Connection, deployment);
    const p = await a.planDeposit({ owner: holder.data.owner, account: holder.address, sourceToken: await a.quoteTokenAccount(holder.data.owner), amount: 5n });
    expect(p.instructions.length).toBeGreaterThan(0);
  }, 10_000);
});

describe("prefetchedConnection", () => {
  it("answers prefetched keys from one batched read and leaves other reads live", async () => {
    const { conn, calls } = counted();
    const ks = [deployment.dex, deployment.markets.ETH.market];
    const c = await prefetchedConnection(conn, ks);
    expect(calls).toEqual(["getMultipleAccountsInfo"]);
    expect((await c.getAccountInfo(ks[0]))?.data.length).toBeGreaterThan(0);
    expect((await c.getAccountInfo(Keypair.generate().publicKey))).toBeNull();
    expect(calls).toEqual(["getMultipleAccountsInfo", "getAccountInfo"]); // only the unknown key went out
  });
});
