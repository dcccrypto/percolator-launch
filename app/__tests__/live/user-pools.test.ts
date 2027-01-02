// @vitest-environment node
/** The price on the page against the pools as they were on mainnet (__fixtures__ of the keeper's push feed, 23 Dec 2026): the page has to show what the feed prices and the orders fill at. */
import { describe, expect, it } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { priceFromAccounts } from "@/lib/priceStore/dexPoolReader";
import fx from "./fixtures/user-pools.json";

type Acc = { address: string; owner: string; data: string };
type Row = { leg: { dex: string; pool: string; baseMint: string; quoteMint: string; baseDecimals: number; quoteDecimals: number }; account: Acc; vaultA?: Acc; vaultB?: Acc; jupiterUsd: number };
const rows = fx as unknown as Record<string, Row>, SOL = BigInt(Math.round(fx.solUsd * 1e6));
const read = async (k: string, change: (pool: Buffer) => void = () => {}, o: { token?: string; sol?: bigint } = {}) => {
  const r = rows[k]!, at = new Map([r.account, r.vaultA, r.vaultB].flatMap((a) => (a ? [[a.address, { owner: new PublicKey(a.owner), data: Buffer.from(a.data, "base64") }] as const] : []))); change(at.get(r.leg.pool)!.data);
  const cache = new Map([[r.leg.pool, { base: r.leg.baseDecimals, quote: r.leg.quoteDecimals }]]);
  return priceFromAccounts({} as never, { poolAddress: r.leg.pool, dexType: r.leg.dex as never, label: o.token ?? r.leg.baseMint }, cache, "sol" in o ? o.sol : SOL, async (pk) => at.get(pk.toBase58()) ?? null);
};
const off = (a: number, b: number) => Math.abs(a / b - 1);

describe("the live price of a token's own pool", () => {
  it.each(["pumpswap_neet_sol", "pumpswap_virtual_sol", "clmm_trump_usdc", "clmm_ray_sol"])("%s: within 1.5 % of what an aggregator paid at that minute", async (k) => {
    const r = await read(k); expect(r.skipReason).toBeUndefined(); expect(off(r.usd!, rows[k]!.jupiterUsd)).toBeLessThan(0.015); expect(off(Number(r.priceE6) / 1e6, r.usd!)).toBeLessThan(0.005);
  });
  it("PumpSwap: the reserve that is not in the vault counts, with its sign", async () => {
    const put = (v: bigint) => (d: Buffer) => { d.writeBigUInt64LE(BigInt.asUintN(64, v), 245); d.writeBigInt64LE(v >> 64n, 253); }, none = (await read("pumpswap_virtual_sol", put(0n))).usd!;
    expect((await read("pumpswap_virtual_sol")).usd! / none).toBeGreaterThan(1.05); expect((await read("pumpswap_virtual_sol", put(-1_000_000_000n))).usd!).toBeLessThan(none);
    expect((await read("pumpswap_virtual_sol", put(-(10n ** 18n)))).skipReason).toMatch(/no quote reserve/);
  });
  it("Raydium CLMM: nothing at its price, or closed for swaps: no price", async () => {
    expect(await read("clmm_trump_usdc", (d) => d.fill(0, 237, 253))).toMatchObject({ skipped: true, priceE6: 0n, skipReason: expect.stringMatching(/no liquidity/) });
    expect(await read("clmm_trump_usdc", (d) => { d[389]! |= 16; })).toMatchObject({ skipped: true, skipReason: expect.stringMatching(/disabled/) });
    expect(await read("clmm_ray_sol", undefined, { sol: undefined })).toMatchObject({ skipped: true, skipReason: expect.stringMatching(/no SOL\/USD/) });
  });
  it("Raydium CLMM: a token worth a thousandth of a cent keeps its digits", async () => {
    const root = BigInt(Math.round(Math.sqrt(0.0000015) * 2 ** 64)), r = await read("clmm_trump_usdc", (d) => { d.writeBigUInt64LE(root & ((1n << 64n) - 1n), 253); d.writeBigUInt64LE(root >> 64n, 261); });
    expect(r.usd! * 1e6).toBeCloseTo(1.5, 6);
  });
  it("Raydium CLMM: the token can be either side of the pool", () => {
    const first = (k: string) => new PublicKey(Buffer.from(rows[k]!.account.data, "base64").subarray(73, 105)).toBase58() === rows[k]!.leg.baseMint;
    expect([first("clmm_trump_usdc"), first("clmm_ray_sol")]).toEqual([true, false]); // both are priced right above
  });
});
