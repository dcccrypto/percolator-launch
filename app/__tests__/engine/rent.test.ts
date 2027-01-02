import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, beforeEach, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { balanceAt, lamportsSaid, rentFor, rentFloor, resetRentCache } from "@/lib/engine/rent";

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

  it("the chain's answer under the app's own rate is taken as it is (devnet, 31 Dec: 2,575 a byte)", async () => {
    expect(await rentFor(conn(async () => 332_175), 1)).toBe(332_175);
  });

  it("a balance that is below nothing or not a whole number is refused; a good one is passed on", async () => {
    const at = Keypair.generate().publicKey;
    for (const v of [-1, 0.5, NaN, Infinity]) expect(() => lamportsSaid(v, at)).toThrow(/ask another node/);
    expect(await balanceAt({ getBalance: async () => 7 }, at, "confirmed")).toBe(7);
  });

  // one row for each line of the table: what one node says for 1 byte, and whether it is kept. The band is 2,575 to 5,080 a byte of (size + 128)
  const LOW = 129 * 2_575, HIGH = 129 * 5_080;
  it.each([
    ["the chain's own price", LOW, LOW, true],
    ["the app's own figure", HIGH, HIGH, true],
    ["between the two", 500_000, 500_000, true],
    ["just under the chain's price", LOW - 1, HIGH, false],
    ["far under it", 5, HIGH, false],
    ["a fraction inside the band", 400_000.5, HIGH, false],
    ["just over the app's figure", HIGH + 1, HIGH, false],
    ["a node with the price of before (6,960)", 129 * 6_960, HIGH, false],
  ])("%s", async (_, answer, used, kept) => {
    const c = conn(async () => answer as number);
    expect(await rentFor(c, 1)).toBe(used);
    expect(c.getMinimumBalanceForRentExemption).toHaveBeenCalledTimes(1);
    c.getMinimumBalanceForRentExemption.mockResolvedValueOnce(LOW + 10);
    expect(await rentFor(c, 1)).toBe(kept ? used : LOW + 10);
  });

  it("a kept answer is asked again after a minute", async () => {
    vi.useFakeTimers();
    const c = conn(async () => 1_030_000);
    expect(await rentFor(c, 272)).toBe(1_030_000);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(await rentFor(c, 272)).toBe(1_030_000);
    expect(c.getMinimumBalanceForRentExemption).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await rentFor(c, 272)).toBe(1_030_000);
    expect(c.getMinimumBalanceForRentExemption).toHaveBeenCalledTimes(2);
  });

  it("a node that says nothing is not waited for, and nothing of it is kept", async () => {
    vi.useFakeTimers();
    const c = conn(() => new Promise<number>(() => {}));
    const got = rentFor(c, 1);
    await vi.advanceTimersByTimeAsync(4_001);
    expect(await got).toBe(HIGH);
    c.getMinimumBalanceForRentExemption.mockResolvedValueOnce(LOW);
    expect(await rentFor(c, 1)).toBe(LOW);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("a node that is silent at a later ask: the price of a byte it gave before is used, so the account costs what the page showed", async () => {
    vi.useFakeTimers();
    expect(await rentFor(conn(async () => (33_900 + 128) * 2_575), 33_900)).toBe((33_900 + 128) * 2_575); // what the page counts its SOL with
    const got = rentFor(conn(() => new Promise<number>(() => {})), 9_347); // the press: another size, and no answer
    await vi.advanceTimersByTimeAsync(4_001);
    expect(await got).toBe((9_347 + 128) * 2_575);
  });

  it("an answer that is no whole price for its bytes says nothing about other sizes", async () => {
    expect(await rentFor(conn(async () => 1_000_165), 165)).toBe(1_000_165);
    expect(await rentFor(conn(async () => { throw new Error("429"); }), 272)).toBe(rentFloor(272));
  });

  it("the fallback is never below the cluster's rent for the sizes the launcher funds (devnet: market 464 B = 1,524,400; record 272 B = 1,030,000), so a fallback account is never short", () => {
    expect(rentFloor(464)).toBeGreaterThanOrEqual(1_524_400);
    expect(rentFloor(272)).toBeGreaterThanOrEqual(1_030_000);
  });
});

describe("every place asks for rent through rentFor", () => {
  const walk = (d: string): string[] => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(p) ? [p] : []; });
  // app/api/mobile: the mobile app is dropped, its route is as it was
  it("no file asks a node for rent directly (web3.js answers 0 on an RPC error)", () => {
    const root = join(__dirname, "../.."), files = ["app", "components", "hooks", "lib"].flatMap((d) => walk(join(root, d)));
    const bad = files.filter((f) => !f.endsWith("lib/rent-read.ts") && !f.includes("/api/mobile/") && readFileSync(f, "utf8").split("\n").some((l) => !/^\s*(\*|\/\/)/.test(l) && /getMinimumBalanceForRentExempt(ion|Mint)?\(/.test(l)));
    expect(bad.map((f) => f.slice(root.length + 1))).toEqual([]);
  });
});
