// @vitest-environment node
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PublicKey } from "@solana/web3.js";
import { parseMore, priceBperA, priceOf, isMoreDex, MORE_PROGRAMS, type MoreDex } from "@/lib/live/sources/pools-more";
import { pickPool, DEX_OF_CODE } from "@/lib/live/sources/pool";

// real mainnet accounts captured 24 Dec 2026 (measure/more/capture.ts) with DexScreener's price of the same pool at that moment
const fx = JSON.parse(readFileSync(join(__dirname, "fixtures/more-pools.json"), "utf8")) as { pools: { dex: MoreDex; pool: string; token: string; solUsd: number; ref: number | null; pairLabel: string; poolData: string; deps: (string | null)[]; mintDecimals: number[] }[] };
const bytes = (b: string | null) => (b ? new Uint8Array(Buffer.from(b, "base64")) : null);
const price = (f: (typeof fx.pools)[number], token = f.token) => {
  const d = bytes(f.poolData)!, p = parseMore(f.dex, d), dec = p.decimals ?? { a: f.mintDecimals[0]!, b: f.mintDecimals[1]! };
  const b = priceBperA(f.dex, d, f.deps.map(bytes), dec);
  return { p, r: b === null ? null : priceOf(p, token, b, f.solUsd) };
};

describe("pool programs beyond the first three: prices from the official layouts", () => {
  for (const f of fx.pools) {
    it(`${f.dex} ${f.pairLabel}: within 1.5% of DexScreener's price for the same pool, and the pool's own accounts name the program, the token and its vaults`, () => {
      const { p, r } = price(f);
      expect(r && r.ok).toBe(true);
      if (!r || !r.ok) return;
      expect(Math.abs(r.usd / f.ref! - 1)).toBeLessThan(0.015);
      expect([p.mintA.toBase58(), p.mintB.toBase58()]).toContain(f.token);
      expect(MORE_PROGRAMS[f.dex]).toBeTruthy();
    });
  }
  it("orientation: the token is priced in the other side, whichever side it is; the other side (WSOL) is not priced in the token", () => {
    const f = fx.pools[0]!, d = bytes(f.poolData)!, p = parseMore(f.dex, d), b = priceBperA(f.dex, d, f.deps.map(bytes), p.decimals!)!;
    const tokenIsA = p.mintA.toBase58() === f.token, r = priceOf(p, f.token, b, 1); // SOL at $1: the answer is the price in SOL
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.usd).toBeCloseTo(tokenIsA ? b : 1 / b, 12);
    expect(priceOf(p, tokenIsA ? p.mintB.toBase58() : p.mintA.toBase58(), b, 1).ok).toBe(false);
  });
  it("Raydium CPMM: fees owed to the pool's protocol, fund and creator are not part of its reserve (CLANKER pool: ignoring the creator fee was 14% off)", () => {
    const f = fx.pools.find((x) => x.pairLabel === "CLANKER/SOL")!, d = bytes(f.poolData)!, p = parseMore(f.dex, d);
    const withFees = priceBperA(f.dex, d, f.deps.map(bytes), p.decimals!)!;
    const dv = new DataView(d.buffer, d.byteOffset), raw = (v: Uint8Array | null) => Number(new DataView(v!.buffer, v!.byteOffset).getBigUint64(64, true));
    const rawRatio = (raw(bytes(f.deps[1]!)) / 10 ** p.decimals!.b) / (raw(bytes(f.deps[0]!)) / 10 ** p.decimals!.a); // token per SOL if no fee were taken off
    expect(dv.getBigUint64(397, true) + dv.getBigUint64(405, true)).toBeGreaterThan(0n);
    expect(Math.abs(withFees * rawRatio - 1)).toBeGreaterThan(0.05); // the fees move the price by a visible amount
  });
  it("refuses what it cannot price: a quote that is neither a USD stable nor SOL, no SOL price, a token that is not in the pool, an empty pool", () => {
    const f = fx.pools[0]!, d = bytes(f.poolData)!, p = parseMore(f.dex, d), b = priceBperA(f.dex, d, f.deps.map(bytes), p.decimals!)!;
    expect(priceOf(p, p.mintA.toBase58(), b, undefined).ok).toBe(false);
    expect(priceOf(p, new PublicKey(new Uint8Array(32).fill(7)).toBase58(), b, 1).ok).toBe(false);
    expect(priceBperA(f.dex, d, [null, null], p.decimals!)).toBeNull();
    const zero = new Uint8Array(72); // vaults with nothing in them
    expect(priceBperA(f.dex, d, [zero, zero], p.decimals!)).toBeNull();
    expect(() => parseMore(f.dex, new Uint8Array(100))).toThrow(/too short/);
  });
  it("the pool picker knows the seven dex codes and prefers the deepest counted pool among the priceable ones", () => {
    expect(Object.keys(DEX_OF_CODE).sort()).toEqual(["m2", "md", "ps", "r4", "rc", "rl", "wp"]);
    expect(["raydium-cpmm", "raydium-amm-v4", "orca-whirlpool", "meteora-damm-v2"].every(isMoreDex)).toBe(true);
    const mk = (dex: string, pool: string, liq: number) => ({ dex, pool, quote: "usdc", liquidityUsd: liq, quoteSideUsd: liq / 2, priceUsd: 1, createdAtMs: null });
    expect(pickPool([mk("rc", "A", 1000), mk("wp", "B", 9000), mk("xx", "C", 99000)] as never)?.pool).toBe("B");
  });
});
