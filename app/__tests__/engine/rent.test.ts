import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { rentFor, rentFloor, resetRentCache } from "@/lib/engine/rent";

const conn = (f: (n: number) => Promise<number>) => ({ getMinimumBalanceForRentExemption: vi.fn(f) });

describe("rentFor: web3.js returns 0 on an RPC error; a 0-lamport createAccount is deleted at the end of the transaction", () => {
  beforeEach(() => { resetRentCache(); vi.useRealTimers(); });

  it("a 0 answer (rate-limited RPC) is retried once and the good answer is used", async () => {
    let calls = 0;
    const c = conn(async () => (++calls === 1 ? 0 : 1_524_400));
    expect(await rentFor(c, 464)).toBe(1_524_400);
    expect(c.getMinimumBalanceForRentExemption).toHaveBeenCalledTimes(2);
  });

  it("two 0 answers fall back to the known rate, never to 0", async () => {
    const c = conn(async () => 0);
    const v = await rentFor(c, 464);
    expect(v).toBe(rentFloor(464));
    expect(v).toBeGreaterThan(0);
  });

  it("a throwing connection also falls back to the known rate", async () => {
    const c = conn(async () => { throw new Error("429"); });
    expect(await rentFor(c, 272)).toBe(rentFloor(272));
  });

  it("negative / NaN answers are not trusted", async () => {
    expect(await rentFor(conn(async () => NaN), 100)).toBe(rentFloor(100));
    expect(await rentFor(conn(async () => -5), 100)).toBe(rentFloor(100));
  });

  it("a good answer is kept for the session (no second RPC call)", async () => {
    const c = conn(async () => 1_030_000);
    expect(await rentFor(c, 272)).toBe(1_030_000);
    expect(await rentFor(c, 272)).toBe(1_030_000);
    expect(c.getMinimumBalanceForRentExemption).toHaveBeenCalledTimes(1);
  });

  it("the fallback is never below the cluster's rent for the sizes the launcher funds (devnet: market 464 B = 1,524,400; record 272 B = 1,030,000), so a fallback account is never short", () => {
    expect(rentFloor(464)).toBeGreaterThanOrEqual(1_524_400);
    expect(rentFloor(272)).toBeGreaterThanOrEqual(1_030_000);
  });
});

describe("every engine createAccount funds through rentFor", () => {
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") ? [p] : []; });
  it("no engine file calls getMinimumBalanceForRentExemption directly (web3.js answers 0 on an RPC error)", () => {
    const bad = walk(join(__dirname, "../../lib/engine")).filter((f) => !f.endsWith("rent.ts") && /getMinimumBalanceForRentExemption\(/.test(readFileSync(f, "utf8")));
    expect(bad).toEqual([]);
  });
});
