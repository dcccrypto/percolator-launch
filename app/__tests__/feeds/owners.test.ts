// @vitest-environment node
// Khubair, 27 Dec: no token whose price pool somebody can empty, and the big honest names in. Who can take how much out of a pool, read from the accounts of its program
import { beforeEach, describe, expect, it } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { POOL_PROGRAMS, UpstreamError } from "@/lib/feeds/collect";
import { checkOwners, knownStays, OWNERS_MS, OWNERS_STALE_MS, readStays, resetOwners, staysOf } from "@/lib/feeds/owners";
import { key } from "./world";

const FARM = "EhhTKczWMGQt46ynNeRX1WfeagwwJd7ufHvCDjRxjo5Q", RAY_LOCK = "3f7GcQFG397GAaEnv51zR6tsTVihYRydnydDD1cXekxH", RAY_LOCK_CL = "kN1kEznaF5Xbd8LYuqtEFcxzWSBk5Fv6ygX6SqEGJVy", BURN = "1nc1nerator11111111111111111111111111111111", TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const programOf = (dex: string) => Object.entries(POOL_PROGRAMS).find(([, p]) => p.dex === dex)![0];
/** an address of a program: nobody has a key for it, as a multisig's or a vault's */
const programHeld = () => PublicKey.findProgramAddressSync([Keypair.generate().publicKey.toBuffer()], new PublicKey(TOKEN))[0].toBase58();
const put = (d: Buffer, o: number, v: string | bigint | number): Buffer => { if (typeof v === "string") new PublicKey(v).toBuffer().copy(d, o); else if (typeof v === "bigint") { d.writeBigUInt64LE(v & 0xffffffffffffffffn, o); d.writeBigUInt64LE(v >> 64n, o + 8); } else d.writeInt32LE(v, o); return d; };

/** a node that keeps what the programs keep, and answers as the real one does: filters, slices, and only the 20 largest holders */
class Node {
  accounts = new Map<string, { owner: string; data: Buffer }>(); asked: string[] = []; /** does it have the asset API? */ assets = true; /** NFTs it does not name in the big answer */ silent = new Set<string>(); down = new Set<string>();
  /** a token account */
  coin(mint: string, owner: string, amount: number, at = key()): string { const d = put(put(Buffer.alloc(165), 0, mint), 32, owner); d.writeBigUInt64LE(BigInt(amount), 64); this.accounts.set(at, { owner: TOKEN, data: d }); return at; }
  mint(supply: number): string { const at = key(), d = Buffer.alloc(82); d.writeBigUInt64LE(BigInt(supply), 36); this.accounts.set(at, { owner: TOKEN, data: d }); return at; }
  /** an ordinary pool: `issued` LP tokens, of which `held` are with somebody; the rest was burnt */
  shares(dex: "r4" | "rc" | "ps", issued: number, held: [string, number][]): string {
    const [m, i, size] = { r4: [464, 720, 752], rc: [136, 333, 637], ps: [107, 203, 300] }[dex] as [number, number, number], lp = this.mint(held.reduce((s, h) => s + h[1], 0)), d = put(Buffer.alloc(size), m, lp); d.writeBigUInt64LE(BigInt(issued), i);
    for (const [o, n] of held) this.coin(lp, o, n); return this.add(dex, d);
  }
  add(dex: string, data: Buffer): string { const at = key(); this.accounts.set(at, { owner: programOf(dex), data }); return at; }
  /** a concentrated pool at tick 0, price 1; every position: owner, liquidity, ticks */
  positions(dex: "wp" | "rl", ps: { owner: string | null; l: number; from?: number; to?: number; locked?: boolean }[]): { pool: string; nfts: string[] } {
    const wp = dex === "wp", d = Buffer.alloc(wp ? 653 : 1544), at = ps.reduce((s, p) => ((p.from ?? -443_000) <= 0 && 0 < (p.to ?? 443_000) ? s + p.l : s), 0); put(put(d, wp ? 49 : 237, BigInt(at)), wp ? 65 : 253, 1n << 64n); const pool = this.add(dex, d);
    const nfts = ps.map((p) => {
      const nft = this.mint(p.owner ? 1 : 0), q = Buffer.alloc(wp ? 216 : 281); if (p.owner) this.coin(nft, p.owner, 1);
      const [a, n, l, lo, hi] = wp ? [8, 40, 72, 88, 92] : [41, 9, 81, 73, 77]; put(put(put(put(put(q, a!, pool), n!, nft), l!, BigInt(p.l)), lo!, p.from ?? -443_000), hi!, p.to ?? 443_000); const where = this.add(dex, q);
      if (p.locked) this.add(dex, put(put(Buffer.alloc(241), 8, where), 72, pool));
      return nft;
    });
    return { pool, nfts };
  }
  /** Meteora DAMM v2 */
  damm(locked: number, ps: { owner: string; free?: number; vested?: number; moved?: boolean }[]): string {
    const d = put(put(Buffer.alloc(1112), 360, BigInt(locked + ps.reduce((s, p) => s + (p.free ?? 0) + (p.vested ?? 0), 0))), 552, BigInt(locked)), pool = this.add("m2", d);
    for (const p of ps) { const nft = this.mint(1), at = PublicKey.findProgramAddressSync([Buffer.from("position_nft_account"), new PublicKey(nft).toBuffer()], new PublicKey(programOf("m2")))[0].toBase58(); this.coin(nft, p.owner, 1, p.moved ? key() : at); this.add("m2", put(put(put(put(Buffer.alloc(408), 8, pool), 40, nft), 152, BigInt(p.free ?? 0)), 168, BigInt(p.vested ?? 0))); }
    return pool;
  }
  /** a Raydium farm; returns who holds the LP tokens for it, and where */
  farm(lp: string, staked: [string, number][], held = staked.reduce((s, x) => s + x[1], 0)): void {
    const vault = this.coin(lp, programHeld(), held), farm = key(); this.accounts.set(farm, { owner: FARM, data: put(Buffer.alloc(200), 16, vault) });
    for (const [o, n] of staked) { const d = put(put(Buffer.alloc(96), 8, farm), 40, o); d.writeBigUInt64LE(BigInt(n), 72); this.accounts.set(key(), { owner: FARM, data: d }); }
  }
  fetch = (async (_u: unknown, init: { body: string }) => {
    const { method, params } = JSON.parse(init.body); this.asked.push(method); const json = (result: unknown) => new Response(JSON.stringify({ result })), cut = (d: Buffer, s?: { offset: number; length: number }) => [(s ? d.subarray(s.offset, s.offset + s.length) : d).toString("base64"), "base64"];
    if (this.down.has(method)) return new Response(JSON.stringify({ error: { code: -32000, message: "no" } }));
    if (method === "getMultipleAccounts") return json({ value: params[0].map((k: string) => { const a = this.accounts.get(k); return a ? { owner: a.owner, data: cut(a.data, params[1].dataSlice) } : null; }) });
    if (method === "getProgramAccounts") return json([...this.accounts].filter(([, a]) => a.owner === params[0] && params[1].filters.every((f: { dataSize?: number; memcmp?: { offset: number; bytes: string } }) => (f.dataSize ? a.data.length === f.dataSize : a.data.subarray(f.memcmp!.offset, f.memcmp!.offset + 32).equals(new PublicKey(f.memcmp!.bytes).toBuffer())))).map(([pubkey, a]) => ({ pubkey, account: { data: cut(a.data, params[1].dataSlice) } })));
    const holders = (mint: string) => [...this.accounts].filter(([, a]) => a.owner === TOKEN && a.data.length === 165 && a.data.subarray(0, 32).equals(new PublicKey(mint).toBuffer())).map(([address, a]) => ({ address, amount: String(a.data.readBigUInt64LE(64)), owner: new PublicKey(a.data.subarray(32, 64)).toBase58() })).sort((x, y) => Number(y.amount) - Number(x.amount));
    if (method === "getTokenLargestAccounts") return json({ value: holders(params[0]).slice(0, 20) });
    if (method === "getAssetBatch") return this.assets ? json(params.ids.map((id: string) => { const h = holders(id)[0]; return this.silent.has(id) || !h ? (h ? { id } : null) : { id, ownership: { owner: h.owner } }; })) : new Response(JSON.stringify({ error: { code: -32601, message: "Method not found" } }));
    throw new Error(method);
  }) as unknown as typeof fetch;
}
let n: Node; beforeEach(() => { n = new Node(); resetOwners(); });
const near = (s: { one: number; three: number }, one: number, three: number) => { expect(s.one).toBeCloseTo(one, 2); expect(s.three).toBeCloseTo(three, 2); };
const people = (k: number, each: number): [string, number][] => Array.from({ length: k }, () => [key(), each]);

describe("ordinary pools: who holds the LP tokens", () => {
  for (const dex of ["r4", "rc", "ps"] as const) it(`${dex}: burnt LP tokens stay for good, one wallet takes its part, three take theirs`, async () => {
    near(await readStays(n.shares(dex, 1000, [[key(), 2]]), n.fetch), 0.998, 0.998);
    near(await readStays(n.shares(dex, 1000, []), n.fetch), 1, 1);
    near(await readStays(n.shares(dex, 1000, [[key(), 1000]]), n.fetch), 0, 0);
    near(await readStays(n.shares(dex, 1000, [[key(), 300], [key(), 200], [key(), 100], [key(), 50]]), n.fetch), 0.7, 0.4);
  });
  it("more LP tokens than the pool says it has issued: parts are of what there is", async () => {
    const s = await readStays(n.shares("r4", 50, [[key(), 60], [key(), 40]]), n.fetch); expect(s.one).toBeCloseTo(0.4); expect(s.three).toBeCloseTo(0);
  });
  it("one wallet with several accounts is one owner; the burn address and Raydium's lock are nobody", async () => {
    const me = key(); near(await readStays(n.shares("rc", 1000, [[me, 300], [me, 300], [key(), 400]]), n.fetch), 0.4, 0);
    near(await readStays(n.shares("rc", 1000, [[BURN, 500], [RAY_LOCK, 480], [key(), 20]]), n.fetch), 0.98, 0.98);
  });
  it("a multisig, a vault or a lock of a program that we do not know is one owner", async () => near(await readStays(n.shares("ps", 1000, [[programHeld(), 950], ...people(5, 10)]), n.fetch), 0.05, 0.03));
  it("a Raydium farm is its stakers, together with what each holds outside of it", async () => {
    const whale = key(), pool = n.shares("r4", 1000, [[whale, 100], ...people(10, 28)]), lp = new PublicKey(n.accounts.get(pool)!.data.subarray(464, 496)).toBase58(); n.accounts.get(lp)!.data.writeBigUInt64LE(1000n, 36);
    n.farm(lp, [[whale, 60], ...people(56, 10)]); near(await readStays(pool, n.fetch), 0.84, 0.784);
  });
  it("a farm whose records do not add up to what lies in it is one owner", async () => {
    const pool = n.shares("r4", 1000, people(10, 38)), lp = new PublicKey(n.accounts.get(pool)!.data.subarray(464, 496)).toBase58(); n.accounts.get(lp)!.data.writeBigUInt64LE(1000n, 36);
    n.farm(lp, people(10, 10), 620); near(await readStays(pool, n.fetch), 0.38, 0.304);
  });
});

describe("Meteora DAMM v2: positions over one range", () => {
  it("what the pool says is locked for good stays; what is locked for a time is its owner's", async () => {
    near(await readStays(n.damm(950, [{ owner: key(), free: 50 }]), n.fetch), 0.95, 0.95);
    near(await readStays(n.damm(100, [{ owner: key(), vested: 900 }]), n.fetch), 0.1, 0.1);
  });
  it("MET, 27 Dec: many small positions are many owners; two positions of one wallet are one; an NFT that was sent on is found", async () => {
    near(await readStays(n.damm(0, people(100, 10).map(([owner, free]) => ({ owner, free }))), n.fetch), 0.99, 0.97);
    const me = key(); near(await readStays(n.damm(0, [{ owner: me, free: 300 }, { owner: me, free: 300, moved: true }, { owner: key(), free: 400 }]), n.fetch), 0.4, 0);
  });
});

for (const dex of ["wp", "rl"] as const) describe(`${dex}: positions, near the price`, () => {
  it("BIRB: one wallet has all of it. JUP: many owners", async () => {
    near(await readStays(n.positions(dex, [{ owner: key(), l: 1e12 }]).pool, n.fetch), 0, 0);
    near(await readStays(n.positions(dex, Array.from({ length: 10 }, () => ({ owner: key(), l: 1e12 }))).pool, n.fetch), 0.9, 0.7);
  });
  it("one wallet with many positions is one owner, and SPX: three with a third each leave nothing", async () => {
    const me = key(); near(await readStays(n.positions(dex, [...Array.from({ length: 8 }, () => ({ owner: me, l: 1e12 })), { owner: key(), l: 2e12 }]).pool, n.fetch), 0.2, 0);
    const s = await readStays(n.positions(dex, [1, 2, 3].map(() => ({ owner: key(), l: 1e12 }))).pool, n.fetch); near(s, 0.667, 0);
  });
  it("a crowd whose money lies far from the price does not hide the one who holds the price", async () => {
    const far = Array.from({ length: 30 }, () => ({ owner: key(), l: 1e14, from: 8_000, to: 20_000 }));
    near(await readStays(n.positions(dex, [{ owner: key(), l: 9e12 }, { owner: key(), l: 1e12 }, ...far]).pool, n.fetch), 0.1, 0);
  });
  it("... nor the one who holds what lies just beside the price", async () => {
    // a crowd holds the price itself, one wallet all that comes after it on both sides; thirty others hold more, but out of reach
    const far = Array.from({ length: 30 }, () => ({ owner: key(), l: 1e15, from: 8_000, to: 20_000 })), crowd = Array.from({ length: 12 }, () => ({ owner: key(), l: 1e11, from: -120, to: 120 })), whale = key();
    const wide = [{ owner: whale, l: 1e13, from: 120, to: 4_200 }, { owner: whale, l: 1e13, from: -4_200, to: -120 }], beside = async (more: typeof far) => readStays(n.positions(dex, [...crowd, ...wide, ...more]).pool, n.fetch);
    const alone = await beside([]); expect(alone.one).toBeLessThan(0.1); expect(await beside(far)).toEqual(alone);
  });
  it("PENGU: a thin strip at the price over a wide pool of others is not the pool; who holds one side of it is", async () => {
    const crowd = Array.from({ length: 10 }, () => ({ owner: key(), l: 1e11 }));
    // down to a quarter under the price the strip pays out 1e13 * (1 - 1.0001^-32) and the ten together 1e12 * (1 - 1 / sqrt(1.25))
    const strip = 1e13 * (1 - 1.0001 ** -32), wide = 1e12 * (1 - 1 / Math.sqrt(1.25)); near(await readStays(n.positions(dex, [{ owner: key(), l: 1e13, from: -64, to: 64 }, ...crowd]).pool, n.fetch), wide / (wide + strip), (0.8 * wide) / (wide + strip));
    expect((await readStays(n.positions(dex, [{ owner: key(), l: 1e13, from: -443_000, to: 64 }, { owner: key(), l: 1e13, from: -64, to: 443_000 }, ...crowd]).pool, n.fetch)).one).toBeLessThan(0.2);
  });
  it("an NFT that is burnt, or that is locked for good: nobody can take that position out", async () => {
    near(await readStays(n.positions(dex, [{ owner: null, l: 9e12 }, { owner: key(), l: 1e12 }]).pool, n.fetch), 0.9, 0.9);
    near(await readStays(n.positions(dex, [{ owner: dex === "rl" ? RAY_LOCK_CL : key(), l: 9e12, locked: dex === "wp" }, { owner: key(), l: 1e12 }]).pool, n.fetch), 0.9, 0.9);
  });
  it("a node without the asset API is asked one by one; who the big answer leaves out is asked for", async () => {
    n.assets = false; const me = key(), p = n.positions(dex, [{ owner: me, l: 4e12 }, { owner: me, l: 4e12 }, { owner: key(), l: 2e12 }]); near(await readStays(p.pool, n.fetch), 0.2, 0);
    n.assets = true; n.silent.add(p.nfts[1]!); near(await readStays(p.pool, n.fetch), 0.2, 0);
  });
  it("too many without a name, or a question that fails: cannot check now, never a pass", async () => {
    n.assets = false; await expect(readStays(n.positions(dex, Array.from({ length: 90 }, () => ({ owner: key(), l: 1e12 }))).pool, n.fetch)).rejects.toBeInstanceOf(UpstreamError);
    n.assets = true; const p = n.positions(dex, [{ owner: key(), l: 1e12 }]); n.down.add("getProgramAccounts"); await expect(readStays(p.pool, n.fetch)).rejects.toBeInstanceOf(UpstreamError);
  });
  it("nothing near the price: nothing stays", async () => near(await readStays(n.positions(dex, [{ owner: key(), l: 1e12, from: 9_000, to: 12_000 }]).pool, n.fetch), 0, 0));
});

describe("the kept answer", () => {
  it("one check for all who ask, kept for hours; then asked again, and while that fails the old one counts for two days, no longer", async () => {
    const pool = n.shares("ps", 1000, [[key(), 100]]), t = 1_000_000; expect(knownStays(pool, t)).toBeUndefined();
    const all = await Promise.all([1, 2, 3].map(() => checkOwners(pool, n.fetch, t))); near(all[2]!, 0.9, 0.9); const asked = n.asked.length;
    await checkOwners(pool, n.fetch, t + OWNERS_MS - 1); expect(n.asked.length).toBe(asked); expect(knownStays(pool, t + 1)).toEqual(all[0]);
    n.down.add("getMultipleAccounts"); near(await checkOwners(pool, n.fetch, t + OWNERS_MS), 0.9, 0.9); expect(n.asked.length).toBeGreaterThan(asked);
    await expect(checkOwners(pool, n.fetch, t + OWNERS_STALE_MS)).rejects.toBeInstanceOf(UpstreamError); expect(knownStays(pool, t + OWNERS_STALE_MS)).toBeUndefined();
  });
  it("a check that failed is not repeated at once by the next who ask", async () => {
    const pool = n.shares("ps", 1000, []); n.down.add("getMultipleAccounts"); await expect(checkOwners(pool, n.fetch, 1e6)).rejects.toThrow(); const asked = n.asked.length;
    await expect(checkOwners(pool, n.fetch, 1e6 + 1)).rejects.toThrow(); expect(n.asked.length).toBe(asked); n.down.clear(); near(await checkOwners(pool, n.fetch, 1e6 + 6_000), 1, 1);
  });
  it("parts that belong to nobody are not missed", () => { expect(staysOf([])).toEqual({ one: 1, three: 1 }); expect(staysOf([[null, 0.6], ["a", 0.4]])).toEqual({ one: 0.6, three: 0.6 }); });
});
