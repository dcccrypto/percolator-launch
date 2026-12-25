// @vitest-environment node
/** ux-speed-1223: a plan (close / withdraw / deposit) reads the accounts its builder needs in ONE batch first. The instructions must be exactly those of the plain path. */
import { createAssociatedTokenAccountIdempotentInstruction } from "@solana/spl-token";
import { describe, it, expect } from "vitest";
import { parseMarket } from "@percolator/lean";
import { LeanAdapter } from "@/lib/engine/lean";
import { cycleConnection, prefetchedConnection } from "@/lib/engine/addons/views/batch";
import { Keypair, SYSVAR_CLOCK_PUBKEY, type Connection, type PublicKey } from "@solana/web3.js";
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
  const ethLong = async () => (await plain.client.findPortfolios()).find((r) => r.data.legs.some((l) => l.sideName === "long" && l.rawBasis > 0n && plain.client.symbolOf(l.market, l.marketId) === "ETH"))!;
  const closeArgs = async (a: LeanAdapter) => { const holder = await ethLong(); const size = (await a.findAccount(holder.data.owner))!.positions.find((p) => p.symbol === "ETH")!.closeSize!; return { owner: holder.data.owner, account: holder.address, marketId: "ETH", size }; };
  const plainClose = (a: LeanAdapter, x: { owner: PublicKey; account: PublicKey; size: bigint }) => a.client.closePosition({ portfolio: x.account, taker: x.owner, symbol: "ETH", qty: x.size, maxSlippageBps: undefined });
  it("close: same instructions as the plain client, far fewer single reads, the batch comes first", async () => {
    const args = await closeArgs(plain);
    const want = await plainClose(plain, args);
    const base = counted(); await plainClose(new LeanAdapter(base.conn, deployment), args);
    const { conn, calls } = counted();
    const a = new LeanAdapter(conn, deployment);
    await a.planClose(args);                       // first plan: learns the AMM's LP portfolio
    calls.length = 0;
    const p2 = await a.planClose(args);             // later plans: one batched read, then the builder's own reads are answered from it
    expect(ser(p2.instructions)).toEqual(ser(want));
    expect(calls[0]).toBe("getMultipleAccountsInfo");
    // the accounts every plan needs (dex, the taker's portfolio, the market, the AMM ctx and LP) are not asked for again: the batch is the only request
    expect(calls).toEqual(["getMultipleAccountsInfo"]);
  });
  /** the fixture chain, recording every account the node is asked for, request by request */
  const recorded = () => {
    const asked: string[][] = [];
    const spy = new Proxy(new FixtureConnection(fx), { get: (t, pr, r) => (pr === "getAccountInfo" ? async (k: PublicKey) => { asked.push([k.toBase58()]); return t.getAccountInfo(k); }
      : pr === "getMultipleAccountsInfo" ? async (ks: PublicKey[]) => { asked.push(ks.map((k) => k.toBase58())); return t.getMultipleAccountsInfo(ks); } : Reflect.get(t, pr, r)) });
    return { conn: spy as unknown as Connection, asked };
  };
  it("deposit and withdraw read the dex and the portfolio from the batch, not one by one", async () => {
    const holder = (await plain.client.findPortfolios())[0];
    const { conn, asked } = recorded();
    const a = new LeanAdapter(conn, deployment);
    const dest = await a.quoteTokenAccount(holder.data.owner);
    await a.planDeposit({ owner: holder.data.owner, account: holder.address, sourceToken: dest, amount: 5n });
    expect(asked).toHaveLength(1); expect(asked[0]).toContain(deployment.dex.toBase58());
    asked.length = 0;
    await a.planWithdraw({ owner: holder.data.owner, account: holder.address, destToken: dest }); // no amount: "everything free" reads the portfolio
    expect(asked).toHaveLength(1); expect(asked[0]).toEqual(expect.arrayContaining([holder.address.toBase58(), deployment.dex.toBase58()]));
  });
  it("every plan reads the chain afresh: a market whose mark moved between two plans gives a new limit price", async () => {
    const fxm = rewriteFixture();
    const a = new LeanAdapter(new FixtureConnection(fxm).asConnection(), deployment);
    const args = { ...(await closeArgs(plain)), maxSlippageBps: 50n };
    const p1 = await a.planClose(args);
    // the chain moves: the ETH market's mark price goes up 10% (same slab, new bytes); a plan made afterwards must see it
    const mk = fxm.accounts.find((x) => x.address === deployment.markets.ETH.market.toBase58())!;
    const m0 = parseMarket(Buffer.from(mk.b64, "base64")), buf = Buffer.from(mk.b64, "base64");
    const off = findU64(buf, m0.markPrice); expect(off).toBeGreaterThanOrEqual(0);
    buf.writeBigUInt64LE((m0.markPrice * 110n) / 100n, off); mk.b64 = buf.toString("base64");
    const p2 = await a.planClose(args);
    expect(ser(p2.instructions)).not.toEqual(ser(p1.instructions));
  });
  it("close, withdraw and deposit: identical instructions to the plain client", async () => {
    const rows = await plain.client.findPortfolios();
    const holder = rows.find((r) => r.data.legs.some((l) => l.sideName === "long" && l.rawBasis > 0n && plain.client.symbolOf(l.market, l.marketId) === "ETH"))!;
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
  /** the fixture chain whose batched read fails the first `fails` times; `asked` = the keys of every batched read */
  const failing = (fails: number) => {
    const fc = new FixtureConnection(fx), asked: string[] = [];
    const conn = new Proxy(fc, { get: (t, p, r) => (p === "getMultipleAccountsInfo" ? async (ks: PublicKey[]) => { asked.push(ks.map((k) => k.toBase58()).join()); if (asked.length <= fails) throw new Error("429"); return t.getMultipleAccountsInfo(ks); } : Reflect.get(t, p, r)) });
    return { a: new LeanAdapter(conn as unknown as Connection, deployment), asked };
  };
  const depositArgs = async () => {
    const holder = (await plain.client.findPortfolios()).find((r) => r.data.legs.some((l) => l.rawBasis > 0n))!;
    return { owner: holder.data.owner, account: holder.address, sourceToken: await plain.quoteTokenAccount(holder.data.owner), amount: 5n };
  };
  it("a batch that fails once is asked again, and the plan builds", async () => {
    const args = await depositArgs(), { a, asked } = failing(1);
    const p = await a.planDeposit(args);
    expect(ser(p.instructions)).toEqual(ser(await plain.client.deposit({ portfolio: args.account, depositor: args.owner, sourceToken: args.sourceToken, amount: 5n })));
    expect(asked[1]).toBe(asked[0]);
  }, 10_000);
  it("a batch that always fails is an error: no plan", async () => {
    const args = await depositArgs(), { a, asked } = failing(Infinity);
    await expect(a.planDeposit(args)).rejects.toThrow("429");
    expect(asked.length).toBeGreaterThanOrEqual(2);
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
  it("a read with the clock is answered from memory only when one request brought all of it, and only once", async () => {
    const asked: string[][] = [];
    // every account of an answer carries the number of the request that brought it
    const stamp = () => ({ data: Buffer.from([asked.length]), owner: deployment.dex, executable: false, lamports: 1, rentEpoch: 0 });
    const node = {
      getMultipleAccountsInfo: async (ks: PublicKey[]) => { asked.push(ks.map((k) => k.toBase58())); return ks.map(stamp); },
      getAccountInfo: async (k: PublicKey) => { asked.push([k.toBase58()]); return stamp(); },
    } as unknown as Connection;
    const c = cycleConnection(node), [a, b, x, y] = [0, 1, 2, 3].map(() => Keypair.generate().publicKey), clock = SYSVAR_CLOCK_PUBKEY;
    const read = async (...ks: PublicKey[]) => (await c.getMultipleAccountsInfo(ks)).map((i) => i!.data[0]);
    await c.prefetch([a, b, clock]);
    expect(await read(a, b, clock)).toEqual([1, 1, 1]);
    expect(asked).toHaveLength(1);
    expect(await read(a, b, clock)).toEqual([2, 2, 2]); // the same read again goes to the node
    expect(asked).toHaveLength(2);
    // two accounts of two requests, then an account and the clock of two requests: never put together
    await c.prefetch([x]); await c.getAccountInfo(y);
    expect(await read(x, y, clock)).toEqual([5, 5, 5]);
    expect(asked.at(-1)).toEqual([x, y, clock].map((k) => k.toBase58()));
    const d = Keypair.generate().publicKey;
    await c.prefetch([d]);
    expect(await read(d, clock)).toEqual([7, 7]);
    expect(asked).toHaveLength(7);
  });
});
