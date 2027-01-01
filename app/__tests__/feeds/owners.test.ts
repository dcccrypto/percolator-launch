// @vitest-environment node
// Khubair, 27 Dec: no token whose price pool somebody can empty, and the big honest names in. Who can take how much out of a pool, read from the accounts of its program
import { appendFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { POOL_PROGRAMS, resetCollectCache, UpstreamError } from "@/lib/feeds/collect";
import { evenLiquidity, type Step } from "@/lib/feeds/depth";
import type { Look, PoolFact } from "@/lib/feeds/rules";
import { checkOwners, knownStays, markOf, OWNERS_MS, OWNERS_NOW_MS, readStays, resetOwners, SHARED_MS, staysNear, staysOf } from "@/lib/feeds/owners";
import { isHeld, resetWatch, watchOwners } from "@/lib/feeds/owners-watch";
import { QUOTES, type FeedEvent } from "@/lib/feeds/user-policy";
import { resetFeedLog } from "@/lib/feeds/feed-log";
import { registerFeed, resetRegistrar, type Deps } from "@/lib/feeds/registrar";
import { Chain, key, NOW, poolData, World } from "./world";

const FARM = "EhhTKczWMGQt46ynNeRX1WfeagwwJd7ufHvCDjRxjo5Q", RAY_LOCK = "3f7GcQFG397GAaEnv51zR6tsTVihYRydnydDD1cXekxH", RAY_LOCK_CL = "kN1kEznaF5Xbd8LYuqtEFcxzWSBk5Fv6ygX6SqEGJVy", BURN = "1nc1nerator11111111111111111111111111111111", TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const programOf = (dex: string) => Object.entries(POOL_PROGRAMS).find(([, p]) => p.dex === dex)![0];
/** an address of a program: nobody has a key for it, as a multisig's or a vault's */
const programHeld = () => PublicKey.findProgramAddressSync([Keypair.generate().publicKey.toBuffer()], new PublicKey(TOKEN))[0].toBase58();
const put = (d: Buffer, o: number, v: string | bigint | number): Buffer => { if (typeof v === "string") new PublicKey(v).toBuffer().copy(d, o); else if (typeof v === "bigint") { d.writeBigUInt64LE(v & 0xffffffffffffffffn, o); d.writeBigUInt64LE(v >> 64n, o + 8); } else d.writeInt32LE(v, o); return d; };

/** a node that keeps what the programs keep, and answers as the real one does: filters, slices, and only the 20 largest holders */
class Node {
  accounts = new Map<string, { owner: string; data: Buffer }>(); asked: string[] = []; /** does it have the asset API? */ assets = true; /** NFTs it does not name in the big answer */ silent = new Set<string>(); /** burnt NFTs, and whom that API names for them: the last holder */ burnt = new Map<string, string>(); /** methods whose answer is longer than we take */ long = new Set<string>(); down = new Set<string>();
  /** a token account */
  coin(mint: string, owner: string, amount: number, at = key()): string { const d = put(put(Buffer.alloc(165), 0, mint), 32, owner); d.writeBigUInt64LE(BigInt(amount), 64); this.accounts.set(at, { owner: TOKEN, data: d }); return at; }
  mint(supply: number): string { const at = key(), d = Buffer.alloc(82); d.writeBigUInt64LE(BigInt(supply), 36); this.accounts.set(at, { owner: TOKEN, data: d }); return at; }
  /** an ordinary pool: `issued` LP tokens, of which `held` are with somebody; the rest was burnt */
  shares(dex: "r4" | "rc" | "ps", issued: number, held: [string, number][]): string {
    const [m, i, size] = { r4: [464, 720, 752], rc: [136, 333, 637], ps: [107, 203, 300] }[dex] as [number, number, number], lp = this.mint(held.reduce((s, h) => s + h[1], 0)), d = put(Buffer.alloc(size), m, lp); d.writeBigUInt64LE(BigInt(issued), i);
    for (const [o, n] of held) this.coin(lp, o, n); return this.add(dex, d);
  }
  /** a pool names two vaults: the second mint is SOL, and there is plenty in both */
  add(dex: string, data: Buffer): string {
    const v = ({ wp: [133, 213, 653], rl: [137, 169, 1544], m2: [232, 264, 1112], ps: [139, 171, 300], rc: [72, 104, 637], r4: [336, 368, 752] } as Record<string, number[]>)[dex]!;
    if (data.length === v[2]) { const mints = POOL_PROGRAMS[programOf(dex)]!.mints; put(data, mints[1], QUOTES.SOL.mint); mints.forEach((o, i) => put(data, v[i]!, this.coin(i ? QUOTES.SOL.mint : key(), key(), 1e15))); }
    const at = key(); this.accounts.set(at, { owner: programOf(dex), data }); return at; }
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
  /** Meteora DAMM v2: price 1, one range over all prices */
  damm(locked: number, ps: { owner: string | null; free?: number; vested?: number; moved?: boolean; /** who had it first: the account where it was stays, with nothing in it */ was?: string }[]): string {
    const d = put(put(Buffer.alloc(1112), 360, BigInt(locked + ps.reduce((s, p) => s + (p.free ?? 0) + (p.vested ?? 0), 0))), 552, BigInt(locked)); put(put(put(d, 424, 4_295_048_016n), 440, 79_226_673_521_066_979_257_578_248_091n), 456, 1n << 64n); const pool = this.add("m2", d);
    for (const p of ps) { const nft = this.mint(p.owner ? 1 : 0), at = PublicKey.findProgramAddressSync([Buffer.from("position_nft_account"), new PublicKey(nft).toBuffer()], new PublicKey(programOf("m2")))[0].toBase58(); if (p.was) this.coin(nft, p.was, 0, at); if (p.owner) this.coin(nft, p.owner, 1, p.moved || p.was ? key() : at); this.add("m2", put(put(put(put(Buffer.alloc(408), 8, pool), 40, nft), 152, BigInt(p.free ?? 0)), 168, BigInt(p.vested ?? 0))); }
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
    if (this.long.has(method)) return new Response("x".repeat(17_000_000));
    if (method === "getMultipleAccounts") return json({ value: params[0].map((k: string) => { const a = this.accounts.get(k); return a ? { owner: a.owner, data: cut(a.data, params[1].dataSlice) } : null; }) });
    if (method === "getProgramAccounts") return json([...this.accounts].filter(([, a]) => a.owner === params[0] && params[1].filters.every((f: { dataSize?: number; memcmp?: { offset: number; bytes: string } }) => (f.dataSize ? a.data.length === f.dataSize : a.data.subarray(f.memcmp!.offset, f.memcmp!.offset + 32).equals(new PublicKey(f.memcmp!.bytes).toBuffer())))).map(([pubkey, a]) => ({ pubkey, account: { data: cut(a.data, params[1].dataSlice) } })));
    const holders = (mint: string) => [...this.accounts].filter(([, a]) => a.owner === TOKEN && a.data.length === 165 && a.data.subarray(0, 32).equals(new PublicKey(mint).toBuffer())).map(([address, a]) => ({ address, amount: String(a.data.readBigUInt64LE(64)), owner: new PublicKey(a.data.subarray(32, 64)).toBase58() })).sort((x, y) => Number(y.amount) - Number(x.amount));
    if (method === "getTokenLargestAccounts") return json({ value: holders(params[0]).slice(0, 20) });
    if (method === "getAssetBatch") return this.assets ? json(params.ids.map((id: string) => { const last = this.burnt.get(id); if (last) return { id, burnt: true, ownership: { owner: last } }; const h = holders(id).find((x) => x.amount !== "0"); return this.silent.has(id) || !h ? (h ? { id } : null) : { id, ownership: { owner: h.owner } }; })) : new Response(JSON.stringify({ error: { code: -32601, message: "Method not found" } }));
    throw new Error(method);
  }) as unknown as typeof fetch;
}
let n: Node; beforeEach(() => { n = new Node(); resetOwners(); });
/** the node answers this question, with nothing in it */
const blank = (method: string) => (async (u: string, i: RequestInit) => { const b = JSON.parse(String(i.body)); if (b.method !== method) return n.fetch(u, i); return new Response(JSON.stringify({ result: method === "getTokenLargestAccounts" ? { value: [] } : [] })); }) as typeof fetch;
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
  /** a pool of a thousand LP tokens: so many people with so much each, and a farm */
  const withFarm = (hold: [string, number][], staked: [string, number][], held?: number) => { const pool = n.shares("r4", 1000, hold), lp = new PublicKey(n.accounts.get(pool)!.data.subarray(464, 496)).toBase58(); n.accounts.get(lp)!.data.writeBigUInt64LE(1000n, 36); n.farm(lp, staked, held); return { pool, lp }; };
  it("more lies in a farm than its records say: each record counts for itself, and the rest was not counted", async () => { const s = await readStays(withFarm(people(10, 38), people(10, 10), 620).pool, n.fetch); near(s, 0.442, 0.366); near(s.seen!, 0.962, 0.886); });
  it("a stranger sends LP tokens into the farm of an honest pool: it stays an honest pool, and what he sent is all that is not known", async () => {
    const s = await readStays(withFarm(people(29, 10), people(70, 10), 710).pool, n.fetch); near(s, 0.98, 0.96); near(s.seen!, 0.99, 0.97);
  });
  it("... nor does he hide behind it: 476 in his wallet, 300 staked and 4 sent along are 776 of a thousand", async () => {
    const me = key(), s = await readStays(withFarm([[me, 476], ...people(22, 10)], [[me, 300]], 304).pool, n.fetch); near(s, 0.22, 0.2); near(s.seen!, 0.224, 0.204);
  });
  it("a farm with next to nothing in it and no staker at all: the pool is judged by the rest", async () => {
    const s = await readStays(withFarm(people(50, 19), [], 50).pool, n.fetch); near(s, 0.931, 0.893); near(s.seen!, 0.981, 0.943);
    near(await readStays(withFarm([[key(), 998]], [], 2).pool, n.fetch), 0, 0);
  });
  it("records of more than lies in the farm: each may take out all of theirs, as long as it is there", async () => {
    const a = key(), s = await readStays(withFarm(people(20, 40), [[a, 150], [key(), 150], [key(), 500]], 200).pool, n.fetch); near(s, 0.8, 0.5); expect(s.seen).toBeUndefined();
  });
  it("two farms that name one vault: the stakers of both", async () => {
    const me = key(), { pool, lp } = withFarm(people(10, 40), [[me, 300]], 600), vault = [...n.accounts].find(([, a]) => a.owner === FARM && a.data.length === 200)![1].data.subarray(16, 48), farm = key();
    n.accounts.set(farm, { owner: FARM, data: Buffer.concat([Buffer.alloc(16), vault, Buffer.alloc(152)]) }); const d = put(put(Buffer.alloc(96), 8, farm), 40, me); d.writeBigUInt64LE(300n, 72); n.accounts.set(key(), { owner: FARM, data: d }); expect(lp).toBeTruthy();
    const s = await readStays(pool, n.fetch); near(s, 0.4, 0.32); expect(s.seen).toBeUndefined();
  });
  it.each([99, 101, 20])("what somebody has in a small farm (%i of a thousand) is added to what they hold themselves", async (staked) => {
    const whale = key(), pool = n.shares("r4", 1000, [[whale, 450], ...people(20, 20)]), lp = new PublicKey(n.accounts.get(pool)!.data.subarray(464, 496)).toBase58(); n.accounts.get(lp)!.data.writeBigUInt64LE(1000n, 36);
    n.farm(lp, [[whale, staked]]); const s = await readStays(pool, n.fetch); expect((s.seen ?? s).one).toBeCloseTo(0.55 - staked / 1000, 3);
  });
});

describe("everybody is counted, and what cannot be counted is not nobody's", () => {
  const lpOf = (pool: string) => new PublicKey(n.accounts.get(pool)!.data.subarray(107, 139)).toBase58(), many = (owner: () => string, k: number) => Array.from({ length: k }, (): [string, number] => [owner(), 100]);
  it("one wallet with 41 accounts of LP tokens has all of the pool, also between accounts of others", async () => {
    const me = key(); near(await readStays(n.shares("ps", 4_100, many(() => me, 41)), n.fetch), 0, 0);
    near(await readStays(n.shares("ps", 10_000, [...people(20, 200), ...many(() => me, 60)]), n.fetch), 0.4, 0.36);
  });
  it("two hundred small holders are two hundred owners, and nothing is missing", async () => { const s = await readStays(n.shares("rc", 20_000, many(key, 200)), n.fetch); near(s, 0.995, 0.985); expect(s.seen).toBeUndefined(); });
  it("the 20 largest have nearly all, or nearly all is burnt: nobody else is asked for", async () => {
    await readStays(n.shares("r4", 100_000, [...people(20, 4_000), ...many(key, 3)]), n.fetch); await readStays(n.shares("r4", 1e9, many(key, 60)), n.fetch); expect(n.asked).not.toContain("getProgramAccounts");
  });
  it("a list of holders that is too long: who is behind the 20 largest is not known, it may be the largest, and that is said", async () => {
    n.long.add("getProgramAccounts"); const s = await readStays(n.shares("ps", 10_000, [[key(), 1_000], ...people(19, 200), ...many(key, 52)]), n.fetch); near(s, 0.38, 0.34); near(s.seen!, 0.9, 0.86);
  });
  it("a question for the holders that fails: cannot check now", async () => { n.down.add("getProgramAccounts"); await expect(readStays(n.shares("ps", 4_100, many(key, 41)), n.fetch)).rejects.toBeInstanceOf(UpstreamError); });
  it("holders that do not add up to what there is: the rest is somebody's", async () => { const pool = n.shares("ps", 1_000, people(10, 50)); n.accounts.get(lpOf(pool))!.data.writeBigUInt64LE(1_000n, 36); const s = await readStays(pool, n.fetch); near(s, 0.45, 0.35); near(s.seen!, 0.95, 0.85); });
  it("LP tokens that are there and nobody who holds them, or fewer than half: no answer, not a bad one", async () => {
    await expect(readStays(n.shares("ps", 1_000, people(10, 50)), blank("getTokenLargestAccounts"))).rejects.toBeInstanceOf(UpstreamError); await expect(readStays(n.shares("ps", 4_100, many(key, 41)), blank("getProgramAccounts"))).rejects.toBeInstanceOf(UpstreamError);
    const pool = n.shares("ps", 1_000, people(10, 40)); n.accounts.get(lpOf(pool))!.data.writeBigUInt64LE(1_000n, 36); await expect(readStays(pool, n.fetch)).rejects.toBeInstanceOf(UpstreamError);
  });
  it("Meteora DAMM v2: a pool that states liquidity, and no positions: no answer. All of it locked for good: all of it stays", async () => {
    await expect(readStays(n.damm(100, [{ owner: key(), free: 900 }]), blank("getProgramAccounts"))).rejects.toBeInstanceOf(UpstreamError); near(await readStays(n.damm(1_000, []), n.fetch), 1, 1);
  });
  it("staysOf: what nobody was found for counts as the largest owner's", () => { expect(staysOf([["a", 0.25], ["b", 0.25], [undefined, 0.25]])).toEqual({ one: 0.5, three: 0.25, seen: { one: 0.75, three: 0.5 } }); expect(staysOf([["a", 0.25]], 0.5)).toEqual({ one: 0.25, three: 0.25, seen: { one: 0.75, three: 0.75 } }); });
});

describe("Meteora DAMM v2: positions over one range", () => {
  it("an NFT that was sent on belongs to who has it now, also when the account where it was is still there, empty", async () => {
    const whale = key(); near(await readStays(n.damm(0, Array.from({ length: 10 }, () => ({ owner: whale, was: key(), free: 100 }))), n.fetch), 0, 0);
  });
  it("... and to nobody when it was sent to the burn address, or burnt", async () => {
    const me = key(); near(await readStays(n.damm(0, [{ owner: BURN, was: me, free: 900 }, { owner: key(), free: 100 }]), n.fetch), 0.9, 0.9); near(await readStays(n.damm(0, [{ owner: null, was: me, free: 900 }, { owner: key(), free: 100 }]), n.fetch), 0.9, 0.9);
  });
  it("one wallet with 601 positions, alone or between others, is one owner", async () => {
    const me = key(), mine = Array.from({ length: 601 }, () => ({ owner: me, free: 100 })); near(await readStays(n.damm(0, mine), n.fetch), 0, 0);
    near(await readStays(n.damm(0, [...people(300, 200).map(([owner, free]) => ({ owner, free })), ...mine]), n.fetch), 0.5, 0.497);
  });
  it("a thousand small owners are a thousand owners, none of them unknown", async () => { const s = await readStays(n.damm(0, people(1_000, 100).map(([owner, free]) => ({ owner, free }))), n.fetch); expect(s.one).toBeGreaterThan(0.99); });
  it("liquidity that no position explains is somebody's", async () => {
    const pool = n.damm(100, people(12, 50).map(([owner, free]) => ({ owner, free }))); put(n.accounts.get(pool)!.data, 360, 1_100n); const s = await readStays(pool, n.fetch); near(s, 0.591, 0.5); near(s.seen!, 0.955, 0.864);
  });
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
  it("one owner of all that lies above the price, behind nine larger ones who are all below it", async () => {
    const bids = Array.from({ length: 9 }, () => ({ owner: key(), l: 1e13, from: -3_000, to: 1 })), s = await readStays(n.positions(dex, [...bids, { owner: key(), l: 5e12, from: 1, to: 3_000 }]).pool, n.fetch); expect(s.one).toBeLessThan(0.02); expect(s.three).toBeLessThan(0.02);
  });
  it("three who have all that lies below it together, each harmless alone", async () => {
    const asks = Array.from({ length: 6 }, () => ({ owner: key(), l: 1e12, from: 0, to: 3_000 })), bids = Array.from({ length: 3 }, () => ({ owner: key(), l: 3e12, from: -3_000, to: 0 }));
    const s = await readStays(n.positions(dex, [{ owner: key(), l: 1e12, from: -3_000, to: 3_000 }, ...asks, ...bids]).pool, n.fetch); expect(s.one).toBeGreaterThan(0.3); expect(s.three).toBeLessThan(0.2);
  });
  it("seventy burnt positions with the name of their last holder: nobody's, and not too many to say", async () => {
    const p = n.positions(dex, [...Array.from({ length: 70 }, () => ({ owner: null, l: 1e12, from: -3_000, to: 3_000 })), { owner: key(), l: 1e12, from: -3_000, to: 3_000 }]); for (const x of p.nfts.slice(0, 70)) n.burnt.set(x, key()); const s = await readStays(p.pool, n.fetch); near(s, 70 / 71, 70 / 71); expect(s.seen).toBeUndefined();
  });
  it("called burnt, and it is there all the same: its holder is asked for", async () => { const me = key(), p = n.positions(dex, [{ owner: me, l: 9e12 }, { owner: key(), l: 1e12 }]); n.burnt.set(p.nfts[0]!, key()); near(await readStays(p.pool, n.fetch), 0.1, 0); });
  it("none of it is left, but somebody can make another, or its mint is gone: that is not nobody", async () => {
    for (const how of ["again", "gone"]) { const p = n.positions(dex, [{ owner: null, l: 6e12 }, ...Array.from({ length: 4 }, () => ({ owner: key(), l: 1e12 }))]), nft = p.nfts[0]!; if (how === "gone") n.accounts.delete(nft); else n.accounts.get(nft)!.data.writeUInt32LE(1, 0); const s = await readStays(p.pool, n.fetch); near(s, 0.3, 0.1); near(s.seen!, 0.9, 0.7); }
  });
  it("many that nobody names, among more that are named: they may all be one owner's", async () => {
    const p = n.positions(dex, Array.from({ length: 200 }, () => ({ owner: key(), l: 1e12 }))); for (const x of p.nfts.slice(0, 100)) n.silent.add(x); const s = await readStays(p.pool, n.fetch); near(s, 0.795, 0.785); near(s.seen!, 0.995, 0.985);
  });
  it("an asset API that answers and names nobody, or fewer than half: no answer, not a bad one", async () => {
    for (const named of [0, 60]) { const p = n.positions(dex, Array.from({ length: 200 }, () => ({ owner: key(), l: 1e12 }))); for (const x of p.nfts.slice(named)) n.silent.add(x); await expect(readStays(p.pool, n.fetch), `${named} named`).rejects.toBeInstanceOf(UpstreamError); }
  });
  it("... and when the holder's own account is not named either, also for a few", async () => {
    const p = n.positions(dex, Array.from({ length: 5 }, () => ({ owner: key(), l: 1e12 }))); for (const x of p.nfts) n.silent.add(x); near(await readStays(p.pool, n.fetch), 0.8, 0.4);
    await expect(readStays(p.pool, blank("getTokenLargestAccounts"))).rejects.toBeInstanceOf(UpstreamError);
  });
  it("a list of positions that is empty while the pool states liquidity: no answer. Empty and nothing stated: nothing stays", async () => {
    const p = n.positions(dex, Array.from({ length: 10 }, () => ({ owner: key(), l: 1e12 }))); await expect(readStays(p.pool, blank("getProgramAccounts"))).rejects.toBeInstanceOf(UpstreamError);
    near(await readStays(n.positions(dex, []).pool, n.fetch), 0, 0);
  });
  it("more liquidity at the price than the positions add up to: read once more, then it is somebody's", async () => {
    const p = n.positions(dex, Array.from({ length: 10 }, () => ({ owner: key(), l: 1e12 }))), d = n.accounts.get(p.pool)!.data, at = dex === "wp" ? 49 : 237; put(d, at, 20_000_000_000_000n); const s = await readStays(p.pool, n.fetch); near(s, 0.45, 0.35); near(s.seen!, 0.95, 0.85);
    let asked = 0; const f = (async (u: string, i: RequestInit) => { if (String(i.body).includes("getMultipleAccounts") && ++asked === 3) put(d, at, 10_000_000_000_000n); return n.fetch(u, i); }) as typeof fetch;
    put(d, at, 10_500_000_000_000n); const t = await readStays(p.pool, f); near(t, 0.9, 0.7); expect(t.seen).toBeUndefined();
    asked = 0; put(d, at, 20_000_000_000_000n); await expect(readStays(p.pool, f), "half of it went between the two").rejects.toThrow(/moved/);
    // gone for the one question in the middle, there again at the end: that look was none, and there is another one instead of a no
    resetOwners(); asked = 0; put(d, at, 20_000_000_000_000n); const g = (async (u: string, i: RequestInit) => { if (String(i.body).includes("getMultipleAccounts")) { asked++; if (asked === 3) put(d, at, 10_000_000_000_000n); if (asked === 4) put(d, at, 20_000_000_000_000n); } return n.fetch(u, i); }) as typeof fetch;
    const again = await checkOwners(p.pool, g, 1e6); near(again, 0.45, 0.35); near(again.seen!, 0.95, 0.85); expect(asked).toBeGreaterThan(5);
  });
  it("a list of positions that is too long: nobody is counted, so nothing is safe", async () => { const p = n.positions(dex, [{ owner: key(), l: 1e12 }]); n.long.add("getProgramAccounts"); expect(await readStays(p.pool, n.fetch)).toMatchObject({ one: 0, three: 0, seen: { one: 1, three: 1 } }); });
  it("nothing near the price: nothing stays", async () => near(await readStays(n.positions(dex, [{ owner: key(), l: 1e12, from: 9_000, to: 12_000 }]).pool, n.fetch), 0, 0));
});

it("a pool that is even stays even at every tick, also where the price and a position's end are the same number but for the rounding", () => {
  const ps = Array.from({ length: 10 }, () => ({ l: 1e12, low: 0, high: 0 })); for (let now = -60; now <= 60; now++) for (const wide of [1, 8, 64]) for (const root of [1.0001 ** (now / 2), Math.sqrt(1.0001 ** now), Math.exp((now * Math.log(1.0001)) / 2)]) { const s = staysNear(root, now, ps.map((p) => ({ ...p, low: now, high: now + 9_000 })).concat(ps.map((p) => ({ ...p, low: now - 9_000, high: now + wide - wide }))), [...ps.map((_, i) => `a${i}`), ...ps.map((_, i) => `b${i}`)]); expect(s.one, `${now}`).toBeGreaterThan(0.85); }
});

it("without the largest one, and any three: the same as trying everybody with the count of depth.ts, on pools of all shapes", () => {
  let x = 7; const rnd = (k: number) => { x = (x * 48_271) % 2_147_483_647; return x % k; };
  for (let round = 0; round < 300; round++) {
    const now = rnd(4_000) - 2_000, root = 1.0001 ** ((now + rnd(100) / 100) / 2), owners = 2 + rnd(6), ps = Array.from({ length: 1 + rnd(14) }, (_, i) => { const low = now - 3_000 + rnd(5_000), wide = 1 + rnd(4_000); return i ? { l: 1 + rnd(1_000_000), low, high: low + wide, o: `o${rnd(owners)}` } : { l: 1_000, low: now - 5_000, high: now + 5_000, o: "o0" }; });
    const depth = (gone: string[]) => { const left = ps.filter((p) => !gone.includes(p.o)), net = left.flatMap((p): Step[] => [[p.low, p.l], [p.high, -p.l]]); return evenLiquidity({ liquidity: left.reduce((s, p) => (p.low <= now && now < p.high ? s + p.l : s), 0), root, now }, net); };
    const names = [...new Set(ps.map((p) => p.o))], one = Math.min(...names.map((a) => depth([a]))), three = Math.min(...names.flatMap((a) => names.flatMap((b) => names.map((c) => depth([a, b, c]))))), whole = depth([]), got = staysNear(root, now, ps, ps.map((p) => p.o));
    expect(got.one, `round ${round}`).toBeCloseTo(one / whole, 6); expect(got.three, `round ${round}`).toBeCloseTo(three / whole, 6);
  }
});

/**
 * Council round 6 (N1): dollars that stay without an owner were counted as a part of the LIQUIDITY. A wide position has far more money in the pool for the same liquidity than a narrow one, so the count of a
 * pool without its owner is another number. Here the pool is read twice by the app itself, as it is and WITHOUT the positions of each owner: the two have to agree
 */
it("the money that stays: no fees that lie in the vaults beside the positions, and no more than its part of vaults that have less than the positions say", () => {
  const two = [{ l: 1e12, low: -2_240, high: 2_240 }, { l: 1e12, low: -2_240, high: 2_240 }], side = 2e12 * (1 - 1.0001 ** -1_120), money = (k: number) => staysNear(1, 0, two, ["a", "b"], 0, [k * side, k * side]).money!;
  expect(money(1)).toBeCloseTo(0.5, 9); expect(money(0.5)).toBeCloseTo(0.5, 9); expect(money(2)).toBeCloseTo(0.25, 9); expect(staysNear(1, 0, two, ["a", "b"], 0, [2 * side, 2 * side]).one).toBeCloseTo(0.5, 9);
});
it("liquidity that no position explains weighs the same at every price", () => {
  const at = (t: number) => staysNear(1.0001 ** (t / 2), t, [{ l: 3e12, low: t - 9_000, high: t + 9_000 }, { l: 1e12, low: t - 60_000, high: t + 60_000 }], ["a", "b"], 1e12), was = at(0); expect(was.one).toBeCloseTo(0.2, 6); expect(was.seen!.one).toBeCloseTo(0.4, 6);
  for (const t of [-40_000, 40_000]) { const s = at(t); for (const [x, y] of [[s, was], [s.seen!, was.seen!]] as const) for (const w of ["one", "three", "money"] as const) expect(x[w], `${w} at ${t}`).toBeCloseTo(y[w]!, 6); }
});
/** ms for the random runs: more of them (OWNER_RUNS) get more time */
const LONG = 10_000 * Math.max(6, Number(process.env.OWNER_RUNS ?? 6));
describe.each(["wp", "rl"] as const)("%s: what the pool counts for without its largest owner", (dex) => {
  interface P { o: string; l: number; low: number; high: number }
  const wp = dex === "wp", SPACING = 10, SPAN = SPACING * (wp ? 88 : 60), T64 = 2 ** 64, big = (x: number) => BigInt(Math.round(x));
  /** a pool with these positions, its tick arrays, and in its vaults what lies in the positions; dollars are the second mint */
  const build = (ps: P[], tick: number, root = 1.0001 ** (tick / 2), at = key(), mint = key()): { pool: string; mint: string; data: Buffer } => {
    const d = poolData(dex, mint, QUOTES.USDC.mint, [big(root * T64), big(root * T64)]), rootAt = (t: number) => 1.0001 ** (t / 2), net = new Map<number, bigint>(); let has = [0, 0];
    for (const x of ps) { const a = rootAt(x.low), b = rootAt(x.high), l = BigInt(x.l); net.set(x.low, (net.get(x.low) ?? 0n) + l); net.set(x.high, (net.get(x.high) ?? 0n) - l); has = [has[0]! + x.l * Math.max(0, 1 / Math.max(a, root) - 1 / b), has[1]! + x.l * Math.max(0, Math.min(b, root) - a)];
      const [A, N, L, lo, hi] = wp ? [8, 40, 72, 88, 92] : [41, 9, 81, 73, 77], nft = n.mint(1); n.coin(nft, x.o, 1); n.accounts.set(key(), { owner: programOf(dex), data: put(put(put(put(put(Buffer.alloc(wp ? 216 : 281), A!, at), N!, nft), L!, l), lo!, x.low), hi!, x.high) }); }
    put(put(put(d, wp ? 49 : 237, ps.reduce((q, x) => (x.low <= tick && tick < x.high ? q + BigInt(x.l) : q), 0n)), wp ? 65 : 253, big(root * T64)), wp ? 81 : 269, tick); d.writeUInt16LE(SPACING, wp ? 41 : 235); if (wp) d.writeUInt16LE(SPACING, 43); // 43: the fee tier's number, the spacing again in a pool with a fixed fee
    (wp ? [133, 213] : [137, 169]).forEach((o, i) => put(d, o, n.coin(i ? QUOTES.USDC.mint : mint, at, Math.floor(has[i]!))));
    for (const i of new Set([...net.keys()].map((t) => Math.floor(t / SPAN)))) {
      const start = i * SPAN, seed = wp ? Buffer.from(String(start)) : Buffer.alloc(4), b = Buffer.alloc(wp ? 12 + 88 * 113 : 10_240), i128 = (v: bigint, o: number) => { const u = BigInt.asUintN(128, v); b.writeBigUInt64LE(u & 0xffffffffffffffffn, o); b.writeBigUInt64LE(u >> 64n, o + 8); }; if (!wp) seed.writeInt32BE(start);
      Buffer.from(wp ? [69, 97, 189, 190, 110, 7, 66, 187] : [192, 155, 85, 205, 49, 249, 129, 42]).copy(b); if (wp) b.writeInt32LE(start, 8);
      for (const [t, v] of net) if (Math.floor(t / SPAN) === i) { const k = (t - start) / SPACING, o = wp ? 12 + k * 113 : 44 + k * 168; if (wp) { b[o] = 1; i128(v, o + 1); } else { b.writeInt32LE(t, o); i128(v, o + 4); } }
      n.accounts.set(PublicKey.findProgramAddressSync([Buffer.from("tick_array"), new PublicKey(at).toBuffer(), seed], new PublicKey(programOf(dex)))[0].toBase58(), { owner: programOf(dex), data: b });
    }
    n.accounts.set(at, { owner: programOf(dex), data: d }); return { pool: at, mint, data: d };
  };
  const counts = (l: Look) => 2 * Math.min(l.holds!.quoteSide, l.holds!.tokenSide);
  it("the same as the pool read again without the positions of each owner, one after the other, on pools of all shapes", async () => {
    let x = 11, less = 0, more = 0, sides = 0, exact = 0; const rnd = (k: number) => { x = (x * 48_271) % 2_147_483_647; return x % k; };
    for (let round = 0; round < 40; round++) {
      const tick = SPACING * (rnd(400) - 200) + rnd(SPACING), names = Array.from({ length: 2 + rnd(5) }, () => key()), wide = (k: number) => SPACING * (1 + rnd(k)), mid = SPACING * Math.floor(tick / SPACING);
      // some near the price, some over all prices, some far away on one side
      const ps = [{ o: names[0]!, l: 1e12, low: mid - 6_000, high: mid + 6_000 }, ...Array.from({ length: 3 + rnd(12) }, (): P => { const kind = rnd(4), o = names[rnd(names.length)]!, l = 1e10 * (1 + rnd(300)); return kind === 0 ? { o, l, low: -400_000, high: 400_000 } : kind === 1 ? { o, l: 3 * l, low: mid - wide(300), high: mid + SPACING + wide(300) } : kind === 2 ? { o, l, low: mid + 3_000, high: mid + 3_000 + wide(2_000) } : { o, l, low: mid - 3_000 - wide(2_000), high: mid - 3_000 }; })];
      n = new Node(); const got = await readStays(build(ps, tick).pool, n.fetch), whole = counts(got); let least = whole;
      for (const o of names) { n = new Node(); const left = ps.filter((p) => p.o !== o); least = Math.min(least, left.some((p) => p.low <= tick && tick < p.high) ? counts(await readStays(build(left, tick).pool, n.fetch)) : 0); }
      const off = Math.abs(got.money! - least / whole); expect(off, `round ${round}: nobody is asked for the smallest positions far away, half a per cent of a side`).toBeLessThan(0.006); expect(got.money!, `round ${round}: never more than the truth`).toBeLessThan(least / whole + 1e-6); if (off < 1e-5) exact++; if (got.money! < got.one - 0.02) less++; if (got.money! > got.one + 0.02) more++; if (got.holds!.quoteSide !== got.holds!.tokenSide) sides++;
    }
    expect(less).toBeGreaterThan(5); expect(more).toBeGreaterThan(5); expect(sides).toBeGreaterThan(5); expect(exact).toBeGreaterThan(20);
  }, 120_000);
  /** so many owners with so much liquidity together, in dollars, between two ticks */
  const crowd = (many: number, l: number, low: number, high: number): P[] => Array.from({ length: many }, () => ({ o: key(), l: Math.round((l * 1e6) / many), low, high })), twelve = (l: number, half: number) => crowd(12, l, -half, half);
  /** the liquidity that so many dollars are between two ticks on one side of the price 1 */
  const worth = (usd: number, low: number, high: number): number => { const [a, b] = [low, high].map((t) => 1.0001 ** (Math.abs(t) / 2)) as [number, number]; return usd / Math.abs(1 / a - 1 / b); };
  /** `aside`: dollars in each vault that no position explains */
  const go = async (ps: P[], aside = 0) => {
    n = new Node(); const w = new World(), c = new Chain(), a = build(ps, 0); if (aside) (wp ? [133, 213] : [137, 169]).forEach((o) => { const v = n.accounts.get(new PublicKey(a.data.subarray(o, o + 32)).toBase58())!.data; v.writeBigUInt64LE(v.readBigUInt64LE(64) + BigInt(aside * 1e6), 64); }); resetCollectCache(); resetFeedLog(); resetRegistrar(); resetOwners(); const s = await readStays(a.pool, n.fetch); w.add({ mint: a.mint, price: 1, pools: [{ dex, quote: "USDC", price: 1, address: a.pool, liq: counts(s), account: { owner: programOf(dex), data: a.data } }] }); c.fund(a.mint);
    const r = await registerFeed({ conn: c.conn, admin: c.admin, ids: { program: c.program, set: c.set }, send: c.send, fetch: w.fetch, now: () => NOW, owners: { check: (p, m) => checkOwners(p, n.fetch, NOW, OWNERS_NOW_MS, m) } } as Deps, a.mint, "a", false); return { pool: a.pool, s, whole: counts(s), r, why: (r as { reasons?: string[] }).reasons?.[0] };
  };
  it("the council's pool: one owner over all prices, twelve near the price. $26,000 seemed to stay, $5,541 do: refused, with that number; and an honest one of whose money more stays than of its liquidity is in", async () => {
    const bad = await go([{ o: key(), l: 21_000 * 1e6, low: -440_000, high: 440_000 }, ...twelve(26_250, 2_240)]); expect(bad.whole).toBeGreaterThan(47_000); expect(bad.s.one).toBeGreaterThan(0.5); expect(bad.s.three).toBeGreaterThan(0.4); expect(bad.whole * bad.s.one).toBeGreaterThan(25_000);
    expect(bad.whole * bad.s.money!).toBeLessThan(5_700); expect(bad.r.status).toBe("refused"); expect(bad.why).toMatch(/^If its largest owner takes their money out, the pool that this token's price comes from holds \$5,\d{3}\. A market needs at least \$25,000 to stay/);
    // the other way round: the largest has two fifths of the liquidity in a narrow strip, and little of the money
    const good = await go([{ o: key(), l: 10_000 * 1e6, low: -2_240, high: 2_240 }, ...Array.from({ length: 12 }, () => ({ o: key(), l: (15_000 * 1e6) / 12, low: -440_000, high: 440_000 }))]); expect(good.whole * good.s.one).toBeLessThan(25_000); expect(good.whole * good.s.money!).toBeGreaterThan(29_000); expect(good.r.status, good.why).not.toBe("refused");
  });
  it("money far from the price is somebody's too: when most of the count is the largest owner's far away, it does not stay; when nobody can be found for it, that is said", async () => {
    const small = Array.from({ length: 12 }, (): P => ({ o: key(), l: 1e10, low: -2_240, high: 2_240 })), a = key(), far: P[] = [{ o: a, l: 2e11, low: -40_000, high: -5_000 }, { o: a, l: 2e11, low: 5_000, high: 40_000 }];
    const alone = await readStays(build(small, 0).pool, n.fetch), with_ = build([...small, ...far], 0), s = await readStays(with_.pool, n.fetch); expect(s.one).toBeGreaterThan(0.9); expect(s.money! * counts(s)).toBeCloseTo(counts(alone), 0); expect(s.money).toBeLessThan(0.3); expect(s.seen).toBeUndefined();
    n.assets = false; n.down.add("getTokenLargestAccounts"); const blind = readStays(with_.pool, n.fetch); await expect(blind).rejects.toThrow(UpstreamError);
    n.assets = true; n.down.clear(); const nfts = [...n.accounts].filter(([, x]) => x.owner === TOKEN && x.data.length === 165 && x.data.subarray(32, 64).equals(new PublicKey(a).toBuffer())); expect(nfts).toHaveLength(2); for (const [at, x] of nfts) { n.silent.add(new PublicKey(x.data.subarray(0, 32)).toBase58()); n.accounts.delete(at); }
    const some = await readStays(with_.pool, n.fetch); expect(some.one).toBeGreaterThan(0.9); expect(some.money).toBeLessThan(0.3); expect(some.seen!.money).toBeGreaterThan(0.9);
  });
  it("nobody is asked who has the smallest of the positions far away, half a per cent of the money on their side together, and that part is not known; whoever has a large one there is", async () => {
    const at = (o: string, l: number, from: number, to: number) => ({ owner: o, l, from, to }), who = key(), near = Array.from({ length: 10 }, () => at(key(), 1e12, -9_000, 9_000)), tiny = Array.from({ length: 40 }, () => at(key(), 1e8, 20_000, 60_000));
    const { pool, nfts } = n.positions(dex, [...near, at(who, 1e12, 20_000, 60_000), ...tiny]), ids: string[] = [], f = (async (u: string, i: RequestInit) => { const b = JSON.parse(String(i.body)) as { method: string; params: { ids?: string[] } }; if (b.method === "getAssetBatch") ids.push(...b.params.ids!); return n.fetch(u, i); }) as typeof fetch;
    const s = await readStays(pool, f); expect(new Set(ids)).toEqual(new Set(nfts.slice(0, 11))); expect(s.one).toBeCloseTo(0.9, 6); expect(s.seen!.one).toBeCloseTo(0.9, 6);
  });
  // council round 7: which positions far away are left out, and how much each weighs (O1, O3, O4); fees in the vaults (O2)
  it("O1: money on one side does not hide who has the other: $25,000 of one owner's bids beside $6,000,000 of tokens of thirty others", async () => {
    const near = twelve(28_000, 2_240), whale: P = { o: key(), l: Math.round(worth(25_000e6, -12_000, -3_000)), low: -12_000, high: -3_000 }, asks = (usd: number) => crowd(30, worth(usd, 3_000, 20_000), 3_000, 20_000);
    const alone = await go([...near, ...asks(6e6)]); expect(alone.whole).toBeGreaterThan(5_900); expect(alone.whole).toBeLessThan(6_000);
    for (const usd of [4e6, 6e6, 60e6]) { const g = await go([...near, whale, ...asks(usd)]); expect(g.whole).toBeGreaterThan(55_000); expect(g.s.one).toBeGreaterThan(0.9); expect(g.whole * g.s.money!, `$${usd}`).toBeCloseTo(alone.whole, 0); expect(g.r.status).toBe("refused"); expect(g.why).toMatch(/^If its largest owner takes their money out, the pool that this token's price comes from holds \$5,9\d\d\./); }
    // and the other way round: the small bids of many are in the count, so what stays is not said too small
    const many = await go([...near, ...crowd(60, worth(25_000, -12_000, -3_000), -12_000, -3_000), ...asks(6e6)]); expect(many.whole * many.s.money!).toBeGreaterThan(50_000); expect(many.r.status, many.why).toBe("created");
  }, 60_000);
  it("O1: whoever is large on the thin side is among the sixty that are asked for one by one, before the crowd that has more dollars on the other side", async () => {
    const whale: P = { o: key(), l: Math.round(worth(25_000e6, -12_000, -3_000)), low: -12_000, high: -3_000 }, g = await go([...twelve(28_000, 2_240), ...crowd(140, worth(6e6, 3_000, 20_000), 3_000, 20_000), whale]), nftOf = (o: string) => [...n.accounts.values()].filter((x) => x.owner === TOKEN && x.data.length === 165 && x.data.subarray(32, 64).equals(new PublicKey(o).toBuffer())).map((x) => new PublicKey(x.data.subarray(0, 32)).toBase58());
    const [his] = nftOf(whale.o), others = [...n.accounts.values()].filter((x) => x.owner === programOf(dex) && x.data.length === (wp ? 216 : 281) && x.data.readInt32LE(wp ? 88 : 73) === 3_000).map((x) => new PublicKey(x.data.subarray(wp ? 40 : 9, wp ? 72 : 41)).toBase58()); for (const x of [his!, ...others.slice(0, 65)]) n.silent.add(x);
    const asked: string[] = [], s = await readStays(g.pool, (async (u: string, i: RequestInit) => { const b = JSON.parse(String(i.body)) as { method: string; params: string[] }; if (b.method === "getTokenLargestAccounts") asked.push(b.params[0]!); return n.fetch(u, i); }) as typeof fetch); expect(asked).toHaveLength(60); expect(asked).toContain(his); expect(counts(s) * s.seen!.money!).toBeLessThan(6_000);
  }, 60_000);
  it("O4: six thousand small bids of one wallet are more than are looked at: the rest counts as the largest owner's, not as nobody's", async () => {
    const whale = key(), near = twelve(22_000 / 0.211, 2_240), ps = [...near, ...crowd(20, worth(60_000, 3_000, 20_000), 3_000, 20_000), ...Array.from({ length: 6_000 }, (): P => ({ o: whale, l: Math.round(worth(10e6, -20_000, -3_000)), low: -20_000, high: -3_000 }))];
    const alone = await go(ps.filter((p) => p.o !== whale)); n = new Node(); const { pool } = build(ps, 0), owners = new Map<string, string>(); for (const x of n.accounts.values()) if (x.owner === TOKEN && x.data.length === 165) owners.set(new PublicKey(x.data.subarray(0, 32)).toBase58(), new PublicKey(x.data.subarray(32, 64)).toBase58());
    let asked = 0; const quick = (async (u: string, i: RequestInit) => { const b = JSON.parse(String(i.body)) as { method: string; params: { ids: string[] } }; if (b.method !== "getAssetBatch") return n.fetch(u, i); asked += b.params.ids.length; return new Response(JSON.stringify({ result: b.params.ids.map((id) => ({ id, ownership: { owner: owners.get(id) } })) })); }) as typeof fetch;
    const s = await readStays(pool, quick); expect(asked).toBeGreaterThan(3_000); expect(asked).toBeLessThan(3_100); expect(counts(s)).toBeGreaterThan(80_000); expect(s.one).toBeGreaterThan(0.9); expect(counts(s) * s.money!).toBeCloseTo(alone.whole, 0); expect(s.seen!.money!).toBeGreaterThan(s.money! + 0.1);
  }, 120_000);
  it("O3: the asset API fails for one question and more than sixty have to be asked for: names that are missing far away are missing too, so it is no answer, and nothing is kept", async () => {
    const ps = [...crowd(30, 30_000, -2_240, 2_240), ...crowd(45, 90_000, -9_000, -3_000), ...crowd(45, 90_000, 3_000, 9_000)], g = await go(ps); expect(g.r.status, g.why).toBe("created"); resetOwners();
    let lost = 1; const f = (async (u: string, i: RequestInit) => { if (lost && JSON.parse(String(i.body)).method === "getAssetBatch") { lost--; return new Response(JSON.stringify({ error: { code: -32000, message: "no" } })); } return n.fetch(u, i); }) as typeof fetch;
    await expect(checkOwners(g.pool, f, NOW, OWNERS_NOW_MS)).rejects.toThrow("too many positions without a named holder"); expect(lost).toBe(0); const s = await checkOwners(g.pool, f, NOW + 6_000, OWNERS_NOW_MS); expect(s.money!).toBeCloseTo(g.s.money!, 9); expect(s.seen).toBeUndefined();
  }, 60_000);
  it("O2: fees that nobody has fetched lie in the vaults and in no position: they are no part of what stays, however many", async () => {
    const whale: P = { o: key(), l: 9_900e6, low: -4_000, high: 4_000 }, rest = twelve(10_100, 440_000);
    for (const fee of [0, 3_000, 7_000, 15_000]) { const g = await go([whale, ...rest], fee), alone = await go(rest, fee); expect(alone.whole).toBeGreaterThan(20_100); expect(g.whole * g.s.money!, `$${fee}`).toBeLessThan(alone.whole + 1); expect(g.whole * g.s.money!, `$${fee}`).toBeGreaterThan(20_100); expect(g.r.status).toBe("refused"); if (fee) expect(g.whole).toBeGreaterThan(29_000); }
    // the council's pool: $5,541 stay, also beside $200,000 of fees in each vault
    for (const fee of [0, 20_000, 60_000, 200_000]) { const g = await go([{ o: key(), l: 21_000e6, low: -440_000, high: 440_000 }, ...twelve(26_250, 2_240)], fee); expect(g.whole * g.s.money!, `$${fee}`).toBeGreaterThan(5_500); expect(g.whole * g.s.money!, `$${fee}`).toBeLessThan(5_700); expect(g.r.status).toBe("refused"); }
    // each side by itself, without the fees: somebody has half of the bids, but the least stays without one of the twelve, who all have an equal part of the asks
    const wide = crowd(12, 60_000, -2_240, 2_240), half: P = { o: key(), l: Math.round(worth(6_000e6, -9_000, -3_000)), low: -9_000, high: -3_000 }, g = await readStays((await go([...wide, half], 2_000)).pool, n.fetch), sum = 60_000 * (1 - 1.0001 ** -1_120) + 6_000; expect(counts(g) * g.money!).toBeCloseTo((2 * (sum - 6_000) * 11) / 12, -1);
  }, 60_000);
  /** the money far from the price goes, but for the whale's: $60,000 on each side, or only what lies below the price, positions and vaults */
  const others = (pool: string, sides = [0, 1]) => {
    for (const i of sides) { const o = (wp ? [133, 213] : [137, 169])[i]!; const v = n.accounts.get(new PublicKey(n.accounts.get(pool)!.data.subarray(o, o + 32)).toBase58())!.data; v.writeBigUInt64LE(v.readBigUInt64LE(64) - 60_000_000_000n, 64); }
    for (const [where, x] of [...n.accounts]) if (x.owner === programOf(dex) && x.data.length === (wp ? 216 : 281) && ![2_240, 440_000].includes(Math.abs(x.data.readInt32LE(wp ? 88 : 73))) && sides.includes(x.data.readInt32LE(wp ? 88 : 73) < 0 ? 1 : 0)) n.accounts.delete(where);
  };
  it("O5: ... or during the look itself, once their positions have been read: that is no look, and the next one says what is left", async () => {
    const whale: P = { o: key(), l: 40_000e6, low: -440_000, high: 440_000 }, g = await go([whale, ...twelve(60_000, 2_240), ...crowd(10, worth(60_000, -12_000, -3_000), -12_000, -3_000), ...crowd(10, worth(60_000, 3_000, 12_000), 3_000, 12_000)]); resetOwners(); let gone = false;
    const s = await checkOwners(g.pool, (async (u: string, i: RequestInit) => { const r = await n.fetch(u, i); if (!gone && JSON.parse(String(i.body)).method === "getAssetBatch") { gone = true; others(g.pool); } return r; }) as typeof fetch, NOW, OWNERS_NOW_MS, { price: 1, depth: 100_000 }); expect(gone).toBe(true); expect(counts(s) * s.money!).toBeLessThan(13_000);
  }, 60_000);
  it.each([[[0, 1]], [[1]], [[0]]])("O5: the others take their money far from the price out, on the sides %j, and price and depth stay: who asks for dollars gets a new look, the watch keeps its answer", async (sides) => {
    const whale: P = { o: key(), l: 40_000e6, low: -440_000, high: 440_000 }, far = [...crowd(10, worth(60_000, -12_000, -3_000), -12_000, -3_000), ...crowd(10, worth(60_000, 3_000, 12_000), 3_000, 12_000)], g = await go([whale, ...twelve(60_000, 2_240), ...far]), mark = { price: 1, depth: 100_000 }, looks = () => n.asked.filter((x) => x === "getAssetBatch").length; expect(g.whole * g.s.money!).toBeGreaterThan(100_000);
    resetOwners(); n.asked = []; await checkOwners(g.pool, n.fetch, NOW, OWNERS_NOW_MS, mark); await checkOwners(g.pool, n.fetch, NOW + 1, OWNERS_NOW_MS, mark); expect(looks()).toBe(1);
    others(g.pool, sides);
    const watch = await checkOwners(g.pool, n.fetch, NOW + 2, OWNERS_NOW_MS); expect(looks()).toBe(1); expect(watch.one).toBeCloseTo(g.s.one, 9);
    const now = await checkOwners(g.pool, n.fetch, NOW + 3, OWNERS_NOW_MS, mark); expect(looks()).toBe(2); expect(counts(now) * now.money!).toBeLessThan(13_000);
  }, 60_000);
});

describe("what lies in the pool, from its own accounts", () => {
  const SOL = QUOTES.SOL.mint, USDC = QUOTES.USDC.mint, vaults = { wp: [133, 213], rl: [137, 169], m2: [232, 264], ps: [139, 171], rc: [72, 104], r4: [336, 368] } as const;
  /** `amounts` in the smallest units, in the order of the pool's mints; one of the two is `quote` */
  const holds = async (pool: string, dex: keyof typeof vaults, mints: [string, string], amounts: [number, number]) => { const d = n.accounts.get(pool)!.data; POOL_PROGRAMS[programOf(dex)]!.mints.forEach((o, i) => { put(d, o, mints[i]!); put(d, vaults[dex][i]!, n.coin(mints[i]!, pool, amounts[i]!)); }); const h = (await readStays(pool, n.fetch)).holds; return h && [h.quoteSide, h.tokenSide]; };
  it.each(["r4", "rc", "ps"] as const)("%s: what is in the vault of the SOL side, whichever side that is, without the fees that are set aside in it; the token's is worth the same", async (dex) => {
    const pool = n.shares(dex, 1000, [[key(), 100]]), d = n.accounts.get(pool)!.data; expect(await holds(pool, dex, [key(), SOL], [7, 50e9])).toEqual([50, 50]); expect(await holds(pool, dex, [SOL, key()], [40e9, 7])).toEqual([40, 40]); expect(await holds(pool, dex, [key(), USDC], [7, 50e9])).toEqual([50_000, 50_000]);
    const aside = { r4: [192], rc: [341, 357, 397], ps: [] }[dex]; aside.forEach((o, i) => { d.writeBigUInt64LE(BigInt(i + 1) * 1_000_000_000n, o); d.writeBigUInt64LE(BigInt(i + 1) * 2_000_000_000n, o + 8); }); const first = { r4: 1, rc: 6, ps: 0 }[dex];
    expect(await holds(pool, dex, [SOL, key()], [40e9, 7])).toEqual([40 - first, 40 - first]); expect(await holds(pool, dex, [key(), SOL], [7, 50e9])).toEqual([50 - 2 * first, 50 - 2 * first]);
    expect(await holds(pool, dex, [key(), SOL], [7, 1])).toEqual(first ? [0, 0] : [1e-9, 1e-9]); expect(await holds(pool, dex, [key(), key()], [7, 7]), "neither SOL nor dollars").toBeNull();
  });
  it.each(["wp", "rl"] as const)("%s: what the liquidity near the price stands for, and on each side no more than the vault has", async (dex) => {
    const { pool } = n.positions(dex, Array.from({ length: 10 }, () => ({ owner: key(), l: 1e12 }))); const [q, t] = (await holds(pool, dex, [key(), SOL], [1e15, 1e15]))!; expect(q).toBeCloseTo(10_000, 0); expect(t).toBe(q);
    expect(await holds(pool, dex, [key(), SOL], [4e12, 1e15])).toEqual([q, 4_000]); expect(await holds(pool, dex, [key(), SOL], [1e15, 3e12])).toEqual([3_000, q]); expect(await holds(pool, dex, [SOL, key()], [3e12, 4e12])).toEqual([3_000, 4_000]);
    // at 1.44 times the price the token's vault is worth 1.44 times as much, or 1.44 times less when SOL is the first of the two
    const d = n.accounts.get(pool)!.data, set = () => { put(d, dex === "wp" ? 65 : 253, (12n << 64n) / 10n); put(d, dex === "wp" ? 81 : 269, 3_646); }; set(); const up = (await holds(pool, dex, [key(), SOL], [1e12, 1e15]))!; expect(up[1]).toBeCloseTo(1_440, 0); const down = (await holds(pool, dex, [SOL, key()], [1e15, 1e12]))!; expect(down[1]).toBeCloseTo(694.4, 0);
  });
  it("a vault that the node does not give, or something else in its place: no answer", async () => {
    const pool = n.shares("ps", 1000, [[key(), 100]]), at = new PublicKey(n.accounts.get(pool)!.data.subarray(171, 203)).toBase58(), was = n.accounts.get(at)!; n.accounts.delete(at); await expect(readStays(pool, n.fetch)).rejects.toBeInstanceOf(UpstreamError); n.accounts.set(at, { ...was, data: Buffer.alloc(8) }); await expect(readStays(pool, n.fetch)).rejects.toBeInstanceOf(UpstreamError);
    n.accounts.set(at, was); near(await readStays(pool, n.fetch), 0.9, 0.9);
  });
  it("a price that is among other tick arrays each time it is read: asked three times, then nothing is said", async () => {
    const { pool } = n.positions("wp", [{ owner: key(), l: 1e12 }]), d = n.accounts.get(pool)!.data; d.writeUInt16LE(8, 41); let k = 0; const f = (async (u: string, i: RequestInit) => { k++; put(d, 65, BigInt(Math.round(1.0001 ** ((k * 3_000) / 2) * 2 ** 32)) << 32n); put(d, 81, k * 3_000); return n.fetch(u, i); }) as typeof fetch;
    await expect(readStays(pool, f)).rejects.toThrow(/moved/); expect(k).toBe(4);
  });
  it("m2: a pool that ends at a price, and more fees in its vaults than money (MET, read on 29 Dec: 1,514,763 USDC in the vault, 844,523 of them the pool's)", async () => {
    const l = 3_445e9, d = n.accounts.get(n.damm(0, [{ owner: key(), free: 1 }]))!.data, [pool] = [...n.accounts].find(([, a]) => a.data === d)!, q = (x: number) => BigInt(Math.round(x * 2 ** 40)) << 24n; put(d, 360, BigInt(l) << 64n); put(d, 424, q(Math.sqrt(0.025))); put(d, 440, q(Math.sqrt(10))); put(d, 456, q(Math.sqrt(0.162225))); const mine = [...n.accounts.values()].find((a) => a.data.length === 408)!.data; put(mine, 152, BigInt(l) << 64n);
    const h = (await holds(pool, "m2", [key(), USDC], [7.479e12, 1.5147e12]))!; expect(h[0] / 842_900).toBeCloseTo(1, 2); expect(h[1] / 1_210_800).toBeCloseTo(1, 2); expect((await holds(pool, "m2", [key(), USDC], [1e15, 1e15]))!.map(Math.round), "however many fees there are").toEqual(h.map(Math.round)); expect((await holds(pool, "m2", [key(), USDC], [7.479e12, 5e11]))![0], "and no more than there is").toBe(500_000);
  });
});

describe("the kept answer: only ever for the pool as it was when it was given", () => {
  const mark = { price: 2, depth: 100_000 }, looks = () => n.asked.filter((x) => x === "getTokenLargestAccounts" || x === "getAssetBatch").length;
  /** the pool stands at another tick now, with so much liquidity in the step it stands in */
  const move = (pool: string, dex: "wp" | "rl", tick: number, l: number) => { const d = n.accounts.get(pool)!.data; put(d, dex === "wp" ? 49 : 237, BigInt(Math.floor(l))); put(d, dex === "wp" ? 65 : 253, BigInt(Math.round(1.0001 ** (tick / 2) * 2 ** 32)) << 32n); put(d, dex === "wp" ? 81 : 269, tick); };
  it("one check for all who ask, kept for hours; then asked again, and when that fails nobody gets the old one", async () => {
    const pool = n.shares("ps", 1000, [[key(), 100]]), t = 1_000_000; expect(knownStays(pool, t, mark)).toBeUndefined();
    const all = await Promise.all([1, 2, 3].map(() => checkOwners(pool, n.fetch, t, OWNERS_MS, mark))); near(all[2]!, 0.9, 0.9); expect(looks()).toBe(1);
    await checkOwners(pool, n.fetch, t + OWNERS_MS - 1, OWNERS_MS, mark); expect(looks()).toBe(1); expect(all[0]).toMatchObject(knownStays(pool, t + OWNERS_MS - 1, mark)!);
    n.down.add("getTokenLargestAccounts"); await expect(checkOwners(pool, n.fetch, t + OWNERS_MS, OWNERS_MS, mark)).rejects.toBeInstanceOf(UpstreamError); expect(looks()).toBe(2); expect(knownStays(pool, t + OWNERS_MS, mark)).toBeUndefined();
  });
  it.each<[string, object, boolean]>([["the price 4 % up", { price: 2.08 }, true], ["the price 6 % up", { price: 2.12 }, false], ["the price 6 % down", { price: 1.88 }, false], ["9 % less in it", { depth: 92_000 }, true], ["12 % less in it", { depth: 88_000 }, false], ["12 % more in it", { depth: 112_000 }, false], ["the price 1.58 times", { price: 3.16 }, false]])("%s since the look, as the asker sees it: is the kept answer still one? %o", async (_, is, still) => {
    const pool = n.shares("ps", 1000, [[key(), 100]]), t = 1_000_000, now = { ...mark, ...is }; await checkOwners(pool, n.fetch, t, OWNERS_MS, mark); expect(knownStays(pool, t + 1, now) !== undefined).toBe(still);
    await checkOwners(pool, n.fetch, t + 1, OWNERS_MS, now); expect(looks()).toBe(still ? 1 : 2);
    // looked at anew, it is the answer for what the pool is now
    await checkOwners(pool, n.fetch, t + 2, OWNERS_MS, still ? mark : now); expect(looks()).toBe(still ? 1 : 2);
  });
  it.each(["r4", "rc", "ps"] as const)("%s: the pool itself says how many shares there are, and the asker knows no price: a tenth more and it is looked at again", async (dex) => {
    const pool = n.shares(dex, 1000, [[key(), 100], ...people(9, 100)]), t = 1_000_000, d = n.accounts.get(pool)!.data, at = { r4: 720, rc: 333, ps: 203 }[dex]; await checkOwners(pool, n.fetch, t); d.writeBigUInt64LE(1_090n, at); await checkOwners(pool, n.fetch, t + 1); expect(looks()).toBe(1);
    d.writeBigUInt64LE(1_120n, at); await checkOwners(pool, n.fetch, t + 2); expect(looks()).toBe(2);
  });
  it("Meteora DAMM v2: its liquidity a tenth more, and it is looked at again", async () => {
    const pool = n.damm(0, people(10, 100).map(([owner, free]) => ({ owner, free }))), t = 1_000_000, all = () => n.asked.filter((x) => x === "getProgramAccounts").length; await checkOwners(pool, n.fetch, t); put(n.accounts.get(pool)!.data, 360, 1_090n); await checkOwners(pool, n.fetch, t + 1); expect(all()).toBe(1);
    put(n.accounts.get(pool)!.data, 360, 1_120n); await checkOwners(pool, n.fetch, t + 2); expect(all()).toBe(2);
  });
  it.each(["wp", "rl"] as const)("%s: money leaves what lies beside the price, and the price and its step stay as they are: the depth is another one", async (dex) => {
    // ticks as the program keeps them: a wide pool, and at 200 on both sides most of it ends
    const { pool } = n.positions(dex, Array.from({ length: 10 }, () => ({ owner: key(), l: 1e12, from: -9_000, to: 9_000 }))), d = n.accounts.get(pool)!.data, spacing = 64, per = dex === "wp" ? 88 : 60; d.writeUInt16LE(spacing, dex === "wp" ? 41 : 235); const t = 1_000_000; await checkOwners(pool, n.fetch, t); await checkOwners(pool, n.fetch, t + 1); expect(looks()).toBe(1);
    const array = (first: number, tick: number, net: bigint): void => {
      const seed = dex === "wp" ? Buffer.from(String(first)) : (() => { const b = Buffer.alloc(4); b.writeInt32BE(first); return b; })(), at = PublicKey.findProgramAddressSync([Buffer.from("tick_array"), new PublicKey(pool).toBuffer(), seed], new PublicKey(programOf(dex)))[0].toBase58(), i = (tick - first) / spacing;
      const a = Buffer.alloc(dex === "wp" ? 9_988 : 10_240); if (dex === "wp") { Buffer.from([69, 97, 189, 190, 110, 7, 66, 187]).copy(a); a.writeInt32LE(first, 8); a[12 + i * 113] = 1; put(a, 13 + i * 113, BigInt.asUintN(128, net)); } else { Buffer.from([192, 155, 85, 205, 49, 249, 129, 42]).copy(a); a.writeInt32LE(tick, 44 + i * 168); put(a, 48 + i * 168, BigInt.asUintN(128, net)); }
      n.accounts.set(at, { owner: programOf(dex), data: a });
    };
    array(0, 192, -8_000_000_000_000n); await checkOwners(pool, n.fetch, t + 2); expect(looks()).toBe(2); expect(per).toBeGreaterThan(0);
  });
  it("whoever has prices of his own gets no answer that was given without any: the watch knows none", async () => {
    const pool = n.shares("ps", 1000, [[key(), 100]]), t = 1_000_000; await checkOwners(pool, n.fetch, t); await checkOwners(pool, n.fetch, t + 1); expect(looks()).toBe(1); expect(knownStays(pool, t + 1, mark)).toBeUndefined(); expect(knownStays(pool, t + 1)).toBeUndefined();
    await checkOwners(pool, n.fetch, t + 2, OWNERS_MS, mark); expect(looks()).toBe(2); expect(knownStays(pool, t + 3, mark)).toBeDefined(); expect(knownStays(pool, t + 3), "a list that knows no price").toBeUndefined(); await checkOwners(pool, n.fetch, t + 4); expect(looks()).toBe(2);
    expect(markOf({ pool } as PoolFact)).toBeUndefined(); expect(markOf({ pool, priceUsd: 2, liquidityUsd: 100_000, quoteSideUsd: 40_000 } as PoolFact)).toEqual({ price: 2, depth: 80_000 });
  });
  it("whoever makes a feed gets a young one only", async () => {
    const pool = n.shares("ps", 1000, [[key(), 100]]), t = 1_000_000; await checkOwners(pool, n.fetch, t, OWNERS_MS, mark); await checkOwners(pool, n.fetch, t + OWNERS_NOW_MS - 1, OWNERS_NOW_MS, mark); expect(looks()).toBe(1); await checkOwners(pool, n.fetch, t + OWNERS_NOW_MS, OWNERS_NOW_MS, mark); expect(looks()).toBe(2);
    await checkOwners(pool, n.fetch, t + OWNERS_NOW_MS, 0, mark); expect(looks(), "nothing kept will do").toBe(3);
  });
  it.each(["wp", "rl"] as const)("%s, twenty owners at the first price and one wallet alone from a quarter above: at 1.58 times the price the kept answer is not used, by anybody, and while no look succeeds there is none", async (dex) => {
    for (const first of [mark, undefined]) for (const then of [{ ...mark, price: 3.16 }, undefined]) {
      resetOwners(); n.down.clear(); const { pool } = n.positions(dex, [...Array.from({ length: 20 }, () => ({ owner: key(), l: 1e12, from: -9_000, to: 2_311 })), { owner: key(), l: 1e12, from: 2_311, to: 30_000 }]), t = 1_000_000; near(await checkOwners(pool, n.fetch, t, OWNERS_MS, first), 0.95, 0.85); move(pool, dex, 4_574, 1e12);
      const later = t + 5 * 60_000; n.down.add("getProgramAccounts"); await expect(checkOwners(pool, n.fetch, later, OWNERS_NOW_MS, then)).rejects.toBeInstanceOf(UpstreamError); await expect(checkOwners(pool, n.fetch, later + 60_000)).rejects.toBeInstanceOf(UpstreamError); expect(knownStays(pool, later, { ...mark, price: 3.16 })).toBeUndefined();
      n.down.clear(); near(await checkOwners(pool, n.fetch, later + 120_000, OWNERS_NOW_MS, then), 0, 0);
    }
  });
  it("a look that is out is shared, but not with one who comes when the pool has moved; and the answer that is kept is the one at the new price", async () => {
    const { pool } = n.positions("wp", [...Array.from({ length: 20 }, () => ({ owner: key(), l: 1e12, from: -9_000, to: 2_311 })), { owner: key(), l: 1e12, from: 2_311, to: 30_000 }]), t = 1_000_000, open: (() => void)[] = []; let hold = true;
    const slow = (async (u: string, i: RequestInit) => { if (hold && String(i.body).includes("getAssetBatch")) await new Promise<void>((ok) => { open.push(ok); }); return n.fetch(u, i); }) as typeof fetch, wait = async (k: number) => { for (let i = 0; i < 200 && open.length < k; i++) await new Promise((ok) => setTimeout(ok, 1)); };
    const a = checkOwners(pool, slow, t); await wait(1); const b = checkOwners(pool, slow, t + 1); await new Promise((ok) => setTimeout(ok, 5)); expect(open).toHaveLength(1);
    // the pool stands elsewhere when that look is over: it is made again, and says what is true now
    move(pool, "wp", 4_574, 1e12); hold = false; const c = await checkOwners(pool, slow, t + 2); near(c, 0, 0); open.forEach((ok) => ok()); near(await a, 0, 0); near(await b, 0, 0);
    const before = looks(); near(await checkOwners(pool, slow, t + 3), 0, 0); expect(looks()).toBe(before);
  });
  it("a sight of the pool that fails is no answer either, whatever is kept", async () => { const pool = n.shares("ps", 1000, [[key(), 100]]); await checkOwners(pool, n.fetch, 1e6); n.down.add("getMultipleAccounts"); await expect(checkOwners(pool, n.fetch, 1e6 + 1)).rejects.toBeInstanceOf(UpstreamError); n.down.clear(); near(await checkOwners(pool, n.fetch, 1e6 + 2), 0.9, 0.9); expect(looks()).toBe(1); });
  // the rule itself, against whatever happens in whatever order: prices that run, owners who come and go with their money, hours that pass, askers with and without prices of their own, and the watch among them
  it.each([1, 2, 3, 4])("random days, part %i: every answer that anybody gets is what the chain said when the pool stood within 5 %% of its price and 10 %% of its depth of now, no longer ago than they take", async (part) => {
    let x = part * 7_919; const rnd = (k: number) => { x = (x * 48_271) % 2_147_483_647; return x % k; }, runs = Number(process.env.OWNER_RUNS ?? 6); let given = 0, kept = 0, moved = 0, wrong = 0;
    for (let run = 0; run < runs; run++) {
      resetOwners(); resetWatch(); n = new Node(); const dex = rnd(2) ? "wp" as const : "rl" as const, who = Array.from({ length: 6 }, key), ps = Array.from({ length: 12 }, () => { const from = -4_000 + rnd(12) * 700; return { owner: who[rnd(6)]!, l: (1 + rnd(9)) * 1e11, from, to: from + 700 * (1 + rnd(8)) }; });
      const { pool, nfts } = n.positions(dex, [...ps, { owner: key(), l: 1e10, from: -90_000, to: 90_000 }]), e = { f: key(), m: key(), s: "TKN", p: [[dex, pool, "SOL"]] } as unknown as FeedEvent; let tick = 0, t = 1_000_000; const was: { t: number; price: number; depth: number; is: string; holds: string }[] = [], parts = (s: object) => { const { holds, ...is } = s as { holds?: object }; return { is: JSON.stringify(is), holds: JSON.stringify(holds) }; };
      const active = () => ps.reduce((s, p) => (p.from <= tick && tick < p.to ? s + p.l : s), 1e10), price = () => 1.0001 ** tick;
      // the ticks of this node are not kept as accounts, so the pool's own depth is that of the step it stands in, here and in what it says itself
      const now = async () => { const s = { t, price: price(), depth: active(), ...parts(await readStays(pool, n.fetch)) }; was.push(s); return s; }, /** the owners' parts of then, and the money of now */ right = (s: object, most: number) => (!("holds" in s) || parts(s).holds === was.at(-1)!.holds) && was.some((w) => w.is === parts(s).is && t - w.t < Math.max(1, most) && Math.abs(w.price - price()) <= 0.0501 * Math.min(w.price, price()) && Math.abs(w.depth - active()) <= 0.1001 * Math.min(w.depth, active()));
      for (let i = 0; i < 40; i++) {
        const what = rnd(6); if (what === 0) { tick = Math.max(-5_000, Math.min(9_000, tick + rnd(2_400) - 1_200)); moved++; } else if (what === 1) tick += rnd(300) - 150; else if (what === 2) t += rnd(8 * 3_600_000); else t += rnd(15 * 60_000);
        if (rnd(4) === 0) { const k = rnd(12), to = who[rnd(6)]!; const coin = [...n.accounts].find(([, a]) => a.data.length === 165 && a.data.subarray(0, 32).equals(new PublicKey(nfts[k]!).toBuffer()))![1]; put(coin.data, 32, to); }
        move(pool, dex, tick, active()); await now(); const before = looks(), most = [OWNERS_MS, OWNERS_NOW_MS, 0][rnd(3)]!, mine = rnd(2) ? { price: 100 * price(), depth: active() } : undefined;
        if (rnd(4) === 0) await watchOwners([e], async (p, m) => { const s = await checkOwners(p, n.fetch, t, m); given++; if (!right(s, m)) wrong++; return s; }, () => t);
        else { const s = await checkOwners(pool, n.fetch, t, most, mine); given++; if (looks() === before) kept++; if (!right(s, most)) wrong++; const l = knownStays(pool, t, mine); if (l) { given++; if (!right(l, OWNERS_MS)) wrong++; } }
      }
    }
    if (process.env.OWNER_LOG) appendFileSync(process.env.OWNER_LOG, `random days, part ${part}: ${JSON.stringify({ given, kept, moved, wrong })}\n`); expect(wrong).toBe(0); expect(kept).toBeGreaterThan(5); expect(given).toBeGreaterThan(20 * runs);
  }, LONG);
  /** ten of the twenty small owners' tokens go to one of them */
  const d2 = (pool: string): void => { const lp = new PublicKey(n.accounts.get(pool)!.data.subarray(107, 139)), me = key(); let k = 0; for (const [, a] of n.accounts) if (a.data.length === 165 && a.data.subarray(0, 32).equals(lp.toBuffer()) && k++ < 10) put(a.data, 32, me); };
  /**
   * The same rule where the days above have no weather: a node that loses questions, several who ask at once, looks that take long and overlap while the pool moves. Each question waits until it is let through, one at a time and
   * in any order. The largest holder has a little more at every look, so whose look somebody was given is known. A pool of LP tokens: its number of shares is its depth, what lies in it goes with that, and those who know a price have one that runs
   */
  it.each([1, 2, 3, 4])("random weather, part %i: whatever fails and overlaps, an answer is that of a look at the same price and depth, young enough or still out; and with the node well again there is a new one at once", async (part) => {
    let x = part * 6_007; const rnd = (k: number) => { x = (x * 48_271) % 2_147_483_647; return x % k; }, runs = Number(process.env.OWNER_RUNS ?? 6); const seen = { given: 0, shared: 0, kept: 0, failed: 0, blind: 0, overlap: 0, again: 0, wrong: 0, stuck: 0 };
    interface Asker { t: number; most: number; mark?: { price: number; depth: number }; /** the pool each time this one read it, and in which step the last time */ saws: number[]; sawIn: number; /** how often after its own look had begun: more than once, and the look was made again */ ends: number; /** its own look: begun, and over in which step */ looks: boolean; over: number; got?: Look }
    for (let run = 0; run < runs; run++) {
      resetOwners(); n = new Node(); const pool = n.shares("ps", 1_000_000, people(12, 50_000)), d = n.accounts.get(pool)!.data, all: Asker[] = [], open: ((lost: boolean) => void)[] = [], vault = n.accounts.get(new PublicKey(d.subarray(171, 203)).toBase58())!.data; let t = 1e6, price = 100, step = 0, count = 0; const bad = [0, 5, 15, 40][rnd(4)]!;
      const ask = (most: number, marked: boolean): Promise<void> => {
        const me: Asker = { t, most, mark: marked ? { price, depth: Number(d.readBigUInt64LE(203)) } : undefined, saws: [], sawIn: 0, ends: 0, looks: false, over: Infinity }; all.push(me);
        const through = (async (u: string, i: RequestInit) => {
          const lost = await new Promise<boolean>((go) => { open.push(go); }), b = JSON.parse(String(i.body)); if (lost) { if (all.some((o) => o !== me && o.looks && o.over === Infinity)) seen.blind++; throw new TypeError("fetch failed"); }
          // a sight of the pool: which vaults it has, and then all of it in one answer
          if (b.params[0][0] === pool) { if (b.params[0].length > 1) { me.saws.push(Number(d.readBigUInt64LE(203))); me.sawIn = step; if (me.looks) me.ends++; vault.writeBigUInt64LE(d.readBigUInt64LE(203) * 1_000n, 64); } } else me.looks = true;
          if (b.method !== "getTokenLargestAccounts") return n.fetch(u, i); const said = (await (await n.fetch(u, i)).json()) as { result: { value: { amount: string }[] } }; said.result.value[0]!.amount = String(50_000 + ++count / 1_000); return new Response(JSON.stringify(said));
        }) as typeof fetch;
        return checkOwners(pool, through, t, most, me.mark).then((s) => { me.got = s; seen.given++; }, (e: unknown) => { expect(e).toBeInstanceOf(UpstreamError); seen.failed++; }).then(() => { if (me.looks) me.over = step; });
      };
      const settle = () => new Promise<void>((ok) => { setImmediate(() => setImmediate(ok)); }), let1 = async (lossy: boolean) => { step++; open.splice(rnd(open.length), 1)[0]!(lossy && rnd(100) < bad); await settle(); };
      for (let i = 0; i < 220; i++) {
        const what = rnd(10); if (what < 3 && open.length < 8) { void ask([OWNERS_MS, OWNERS_NOW_MS, 0][rnd(3)]!, rnd(2) === 0); await settle(); if (all.filter((o) => o.looks && o.over === Infinity).length > 1) seen.overlap++; }
        else if (what === 3) d.writeBigUInt64LE(BigInt(Math.round(Number(d.readBigUInt64LE(203)) * [0.8, 0.96, 1.04, 1.25][rnd(4)]!)), 203); else if (what === 4) price *= [0.7, 0.97, 1.03, 1.5][rnd(4)]!;
        else if (what === 5) t += [100, 2_000, 9_000, 40_000, 4 * 60_000, 20 * 60_000, 3 * 3_600_000][rnd(7)]!; else if (open.length) await let1(true);
        if (rnd(50) === 0) { // the weather clears: all that is out comes back, and six seconds later whoever wants a new look has one, whatever has happened before
          while (open.length) await let1(false); t += 6_000; const k = all.length, own = ask(0, rnd(2) === 0); await settle(); while (open.length) await let1(false); await own; if (!all[k]!.got || !all[k]!.looks) seen.stuck++;
        }
      }
      while (open.length) await let1(false); const by = new Map<number, Asker>(); for (const o of all) if (o.looks && o.got) { expect(by.has(o.got.one)).toBe(false); by.set(o.got.one, o); }
      const lies = (o: Asker, shares: number) => Math.abs(o.got!.holds!.quoteSide - shares / 1e6) < 1e-9 && o.got!.holds!.tokenSide === o.got!.holds!.quoteSide;
      const about = (a: number, b: number, part_: number) => Math.abs(a - b) <= part_ * Math.min(a, b) * 1.000001;
      for (const o of all) if (o.looks && o.got) { if (!about(o.saws.at(-2)!, o.saws.at(-1)!, 0.1) || !lies(o, o.saws.at(-2)!)) seen.wrong++; if (o.ends > 1) seen.again++; }
      for (const o of all) { if (!o.got || o.looks) continue; const of = by.get(o.got.one); const age = of ? o.t - of.t : Infinity, kept = age < o.most, out = !!of && of.over >= o.sawIn && age < SHARED_MS;
        if (kept && of && of.over < o.sawIn) seen.kept++; if (out) seen.shared++;
        /* a look is of the pool as it stood before its last round of questions, and the prices of its asker go with the first round only */ if (!of || !(kept || out) || !((kept && lies(o, o.saws.at(-1)!)) || (out && lies(o, of.saws.at(-2)!))) || !about(of.saws.at(-2)!, o.saws.at(-1)!, 0.1) || (o.mark && !(of.mark && of.ends === 1 && about(of.mark.price, o.mark.price, 0.05) && about(of.mark.depth, o.mark.depth, 0.1)))) seen.wrong++; }
    }
    if (process.env.OWNER_LOG) appendFileSync(process.env.OWNER_LOG, `random weather, part ${part}: ${JSON.stringify(seen)}\n`);
    expect({ wrong: seen.wrong, stuck: seen.stuck }).toEqual({ wrong: 0, stuck: 0 }); expect(Math.min(seen.shared, seen.kept, seen.failed, seen.blind, seen.overlap, seen.again), JSON.stringify(seen)).toBeGreaterThan(4);
  }, LONG);
  it("a running feed, a node that loses every tenth question and people who ask in between: with the node well again its pause says within a quarter of an hour what the chain says, and a pause within two hours", async () => {
    let x = 4_099, lose = 0; const rnd = (k: number) => { x = (x * 48_271) % 2_147_483_647; return x % k; }, MIN = 60_000; vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      for (let run = 0; run < 12; run++) {
        resetOwners(); resetWatch(); n = new Node(); const pool = n.shares("ps", 600_000, people(12, 50_000)), e = { f: key(), m: key(), s: "TKN", p: [["ps", pool, "SOL"]] } as unknown as FeedEvent; let t = 1e6;
        const node = (async (u: string, i: RequestInit) => { for (let k = rnd(5); k > 0; k--) await new Promise((ok) => { setImmediate(ok); }); if (rnd(100) < lose) throw new TypeError("fetch failed"); return n.fetch(u, i); }) as typeof fetch;
        const pass = async (minutes: number) => { for (let i = 0; i < minutes; i++) { t += MIN; await Promise.all([watchOwners([e], (p, m) => checkOwners(p, node, t, m), () => t), ...Array.from({ length: rnd(3) }, () => checkOwners(pool, node, t, OWNERS_NOW_MS).catch(() => {}))]); } }, holders = (o?: string) => { for (const [, a] of n.accounts) if (a.data.length === 165) put(a.data, 32, o ?? key()); };
        lose = 10; await pass(120); lose = 0; await pass(16); expect(isHeld(e), `run ${run}, twelve owners`).toBe(false);
        // one wallet has all of it: noticed when the kept answer is six hours old
        holders(key()); lose = 10; await pass(6 * 60); lose = 0; await pass(100); expect(isHeld(e), `run ${run}, one owner`).toBe(true);
        holders(); lose = 10; await pass(120); lose = 0; await pass(16); expect(isHeld(e), `run ${run}, twelve again`).toBe(false);
      }
    } finally { vi.restoreAllMocks(); }
  }, 60_000);
  it("a read of the pool that fails while a look is out changes nothing about that look: it is over when it is over, whether it answers or fails", async () => {
    for (const fails of [false, true]) {
      resetOwners(); n = new Node(); const pool = n.shares("ps", 1000, people(20, 50)), t = 1e6; let go!: () => void, blind = false; const wait = new Promise<void>((ok) => { go = ok; });
      const node = (async (u: string, i: RequestInit) => { const m = JSON.parse(String(i.body)); if (blind && m.params[0][0] === pool) throw new TypeError("fetch failed"); if (m.method === "getTokenLargestAccounts" && !blind) { await wait; if (fails) throw new TypeError("fetch failed"); } return n.fetch(u, i); }) as typeof fetch;
      const a = checkOwners(pool, node, t); a.catch(() => {}); await new Promise((ok) => setTimeout(ok, 5)); blind = true; await expect(checkOwners(pool, node, t + 1)).rejects.toBeInstanceOf(UpstreamError); blind = false; go(); if (fails) await expect(a).rejects.toBeInstanceOf(UpstreamError); else near(await a, 0.95, 0.85);
      const me = key(); for (const [, c] of n.accounts) if (c.data.length === 165) put(c.data, 32, me); near(await checkOwners(pool, n.fetch, t + 5 * 3_600_000, OWNERS_NOW_MS), 0, 0); near(await checkOwners(pool, n.fetch, t + 5 * 3_600_000 + 60_000, 0), 0, 0);
    }
  });
  it("a look that is out for half a minute is not shared any more; and an older look that comes back late does not take the place of a younger one", async () => {
    const pool = n.shares("ps", 1000, people(20, 50)), t = 1e6; let go!: () => void, slow = true; const wait = new Promise<void>((ok) => { go = ok; }), node = (async (u: string, i: RequestInit) => { if (slow && JSON.parse(String(i.body)).method === "getTokenLargestAccounts") { const old = (await (await n.fetch(u, i)).json()) as { result: { value: { amount: string }[] } }; old.result.value[0]!.amount = "60"; await wait; return new Response(JSON.stringify(old)); } return n.fetch(u, i); }) as typeof fetch;
    const a = checkOwners(pool, node, t); await new Promise((ok) => setTimeout(ok, 5)); slow = false; let b: object | undefined; void checkOwners(pool, node, t + SHARED_MS - 1, 0).then((s) => { b = s; }); await new Promise((ok) => setTimeout(ok, 5)); expect(b, "shares it").toBeUndefined();
    d2(pool); const c = await checkOwners(pool, node, t + SHARED_MS, 0); near(c, 0.5, 0.4); go(); const old = await a; expect(old).not.toEqual(c); expect(await checkOwners(pool, node, t + SHARED_MS + 1)).toEqual(c);
  });
  it("half a minute is what it says; an older look that comes back leaves the younger one shared; and a good answer ends the rest after a failure", async () => {
    expect(SHARED_MS).toBe(30_000); const pool = n.shares("ps", 1000, people(20, 50)), t = 1e6, held: (() => void)[] = [], tick = () => new Promise((ok) => setTimeout(ok, 5)); let dead = false;
    const node = (async (u: string, i: RequestInit) => { const m = JSON.parse(String(i.body)).method; if (m === "getTokenLargestAccounts") { const now = await n.fetch(u, i); await new Promise<void>((ok) => { held.push(ok); }); return now; } if (dead) throw new TypeError("fetch failed"); return n.fetch(u, i); }) as typeof fetch;
    const a = checkOwners(pool, node, t); await tick(); const b = checkOwners(pool, node, t + 30_000, 0); await tick(); expect(looks()).toBe(2); held[0]!(); const old = await a;
    const c = checkOwners(pool, node, t + 30_001, 0); await tick(); expect(looks(), "shares the younger one").toBe(2); dead = true; await expect(checkOwners(pool, node, t + 30_002, 0)).rejects.toBeInstanceOf(UpstreamError); dead = false;
    held[1]!(); expect(await c).toBe(await b); expect(await c).not.toBe(old); const d = checkOwners(pool, node, t + 30_003, 0); await tick(); expect(looks(), "a new look at once").toBe(3); held[2]!(); near(await d, 0.95, 0.85);
  });
  it.each(["ps", "m2", "wp", "rl"] as const)("%s: a pool that moves inside a look, after whichever question: the true answer of the pool as it was or as it is now, never a mixture; and none is used when it is back", async (dex) => {
    // `goes`: one owner has 95 % and takes it out. `comes`: an honest pool, and a stranger lays 2.1 times beside it
    for (const way of ["goes", "comes"] as const) {
      const crowd = ({ wp: 1e12, rl: 1e12, m2: 1e12 * 2 ** 64, ps: 1_000 })[dex], big = (way === "goes" ? 380 : 42) * crowd, all = Array.from({ length: 20 }, () => key()), who = key(), make = () => {
        n = new Node(); resetOwners(); const has = way === "goes" ? big : 1;
        if (dex === "ps") { const pool = n.shares("ps", 20 * crowd + has, [[who, has], ...all.map((o): [string, number] => [o, crowd])]), d = n.accounts.get(pool)!.data, lp = n.accounts.get(new PublicKey(d.subarray(107, 139)).toBase58())!.data, mine = [...n.accounts.values()].find((a) => a.data.length === 165 && a.data.subarray(32, 64).equals(new PublicKey(who).toBuffer()))!.data; const vault = n.accounts.get(new PublicKey(d.subarray(171, 203)).toBase58())!.data, inIt = (x: number) => vault.writeBigUInt64LE(BigInt(20 * crowd + x) * 1_000_000n, 64); inIt(has); return { pool, set: (x: number) => { inIt(x); mine.writeBigUInt64LE(BigInt(x), 64); lp.writeBigUInt64LE(BigInt(20 * crowd + x), 36); d.writeBigUInt64LE(BigInt(20 * crowd + x), 203); } }; }
        if (dex === "m2") { const pool = n.damm(0, [{ owner: who, free: has }, ...all.map((owner) => ({ owner, free: crowd }))]), d = n.accounts.get(pool)!.data, mine = [...n.accounts.values()].find((a) => a.data.length === 408)!.data; return { pool, set: (x: number) => { put(mine, 152, BigInt(x)); put(d, 360, BigInt(20 * crowd + x)); } }; }
        const { pool } = n.positions(dex, [{ owner: who, l: has }, ...all.map((owner) => ({ owner, l: crowd }))]), wp = dex === "wp", mine = [...n.accounts.values()].find((a) => a.data.length === (wp ? 216 : 281))!.data; return { pool, set: (x: number) => { put(mine, wp ? 72 : 81, BigInt(x)); put(n.accounts.get(pool)!.data, wp ? 49 : 237, BigInt(20 * crowd + x)); } };
      };
      const [before, after] = way === "goes" ? [big, 1] : [1, big], quiet = make(), truth = await checkOwners(quiet.pool, n.fetch, 1e9), asks = n.asked.length; quiet.set(after); const then = await readStays(quiet.pool, n.fetch); let again = 0; expect(then.holds!.quoteSide / truth.holds!.quoteSide).toBeCloseTo((20 * crowd + after) / (20 * crowd + before), 1); if (way === "goes") expect(truth.one).toBeLessThan(0.1); else expect(truth.one).toBeGreaterThan(0.9);
      for (let k = 1; k <= asks; k++) {
        const w = make(); let q = 0; const f = (async (u: string, i: RequestInit) => { const r = await n.fetch(u, i); if (++q === k) w.set(after); return r; }) as typeof fetch;
        const got = await checkOwners(w.pool, f, 1e9), is = k === 1 || q > asks ? then : truth; if (q > asks) again++; near(got, is.one, is.three); expect(got.seen).toEqual(is.seen); expect(got.holds, "its owners and its money are of one look").toEqual(is.holds);
        w.set(before); near(await checkOwners(w.pool, n.fetch, 1e9 + 6_000, OWNERS_NOW_MS), truth.one, truth.three);
      }
      expect(again).toBeGreaterThanOrEqual(2);
      // one that never stands still: three looks, and then nothing is said, and nothing is asked again at once
      const w = make(); let q = 0, x = before; const f = (async (u: string, i: RequestInit) => { const r = await n.fetch(u, i); if (++q % 2) { x = x === before ? after : before; w.set(x); } return r; }) as typeof fetch, still = await checkOwners(w.pool, f, 1e9).then(() => null, (e: Error) => e.message);
      if (still) { expect(still).toMatch(/moved|without|cannot be read/); await expect(checkOwners(w.pool, n.fetch, 1e9 + 1)).rejects.toThrow(/a moment ago/); }
    }
  });
  it("which vaults and tick arrays a pool has is asked once: a kept answer costs one question, two when the price has gone on to other arrays", async () => {
    const { pool } = n.positions("wp", Array.from({ length: 10 }, () => ({ owner: key(), l: 1e12, from: -90_000, to: 90_000 }))), d = n.accounts.get(pool)!.data; d.writeUInt16LE(8, 41); const cost = async (t: number) => { const was = n.asked.length; await checkOwners(pool, n.fetch, t); return n.asked.length - was; };
    const first = await cost(1e6); expect(first, "the pool, all of it, three about its owners, all of it once more").toBe(6); expect(await cost(1e6 + 1)).toBe(1); expect(await cost(1e6 + 2)).toBe(1); move(pool, "wp", 400, 1e13); expect(await cost(1e6 + 3)).toBe(2); expect(await cost(1e6 + 4)).toBe(1);
    move(pool, "wp", 40_000, 1e13); expect(await cost(1e6 + 5), "a new look").toBe(6); expect(await cost(1e6 + 6)).toBe(1);
  });
  it("three looks at a pool that goes on moving, and no fourth: also when it stands still after them", async () => {
    const pool = n.shares("ps", 1000, people(20, 50)), d = n.accounts.get(pool)!.data; let moves = 0; const f = (async (u: string, i: RequestInit) => { const r = await n.fetch(u, i); if (String(i.body).includes("getTokenLargestAccounts") && ++moves <= 3) d.writeBigUInt64LE(BigInt(1_000 + 200 * moves), 203); return r; }) as typeof fetch;
    await expect(checkOwners(pool, f, 1e6)).rejects.toThrow(/moved/); expect(looks()).toBe(3);
    resetOwners(); moves = 1; await checkOwners(pool, f, 1e6); expect(looks(), "stands still after two: the third counts").toBe(6);
  });
  it("a check that failed is not repeated at once by the next who ask", async () => {
    const pool = n.shares("ps", 1000, []); n.down.add("getMultipleAccounts"); await expect(checkOwners(pool, n.fetch, 1e6)).rejects.toThrow(); const asked = n.asked.length;
    await expect(checkOwners(pool, n.fetch, 1e6 + 1)).rejects.toThrow(); expect(n.asked.length).toBe(asked); n.down.clear(); near(await checkOwners(pool, n.fetch, 1e6 + 6_000), 1, 1);
  });
  it("... also where an answer is kept that the pool has moved away from: the list of holders is not asked for again at once", async () => {
    const pool = n.shares("ps", 1000, [[key(), 100]]), t = 1e6; await checkOwners(pool, n.fetch, t); n.accounts.get(pool)!.data.writeBigUInt64LE(1_200n, 203); n.down.add("getTokenLargestAccounts");
    await expect(checkOwners(pool, n.fetch, t + 1)).rejects.toThrow(); expect(looks()).toBe(2); await expect(checkOwners(pool, n.fetch, t + 4_000)).rejects.toThrow(); expect(looks()).toBe(2); await expect(checkOwners(pool, n.fetch, t + 5_001)).rejects.toThrow(); expect(looks()).toBe(3);
  });
  it("parts that belong to nobody are not missed", () => { expect(staysOf([])).toEqual({ one: 1, three: 1 }); expect(staysOf([[null, 0.6], ["a", 0.4]])).toEqual({ one: 0.6, three: 0.6 }); });
});

/** council round 5, M1: the owners of a pool as it is now, multiplied with the dollars that a token service said a moment ago, before the largest one had taken his out */
describe.each(["ps", "wp"] as const)("%s: a launch on a pool of a million dollars, 99 of a hundred parts of it one wallet's", (dex) => {
  const FULL = 1_000_000; let w: World, c: Chain; beforeEach(() => { resetCollectCache(); resetFeedLog(); resetRegistrar(); w = new World(); c = new Chain(); });
  /** twenty others have the rest. `set`: is the one there? */
  function made(there = true) {
    const mint = key(), at = key(), whale = key(), others = Array.from({ length: 20 }, () => key()), d = poolData(dex, mint, QUOTES.SOL.mint), vaults = ({ ps: [139, 171], wp: [133, 213] } as const)[dex].map((o, i) => { const v = n.coin(i ? QUOTES.SOL.mint : mint, at, 0); put(d, o, v); return n.accounts.get(v)!.data; }); n.accounts.set(at, { owner: programOf(dex), data: d });
    let own: (t: boolean) => void;
    if (dex === "ps") {
      const lp = n.mint(1_000_000), L = n.accounts.get(lp)!.data, mine = n.accounts.get(n.coin(lp, whale, 990_000))!.data; others.forEach((o) => n.coin(lp, o, 500)); put(d, 107, lp);
      own = (t) => { mine.writeBigUInt64LE(t ? 990_000n : 0n, 64); L.writeBigUInt64LE(t ? 1_000_000n : 10_000n, 36); d.writeBigUInt64LE(t ? 1_000_000n : 10_000n, 203); };
    } else {
      const one = 2_500_000_000n, pos = (o: string, l: bigint) => { const nft = n.mint(1), q = put(put(put(put(put(Buffer.alloc(216), 8, at), 40, nft), 72, l), 88, -443_000), 92, 443_000); n.coin(nft, o, 1); n.accounts.set(key(), { owner: programOf("wp"), data: q }); return q; };
      put(d, 65, 1n << 64n); const mine = pos(whale, one * 1980n); others.forEach((o) => pos(o, one)); own = (t) => { put(mine, 72, t ? one * 1980n : 0n); put(d, 49, one * (t ? 2000n : 20n)); };
    }
    // 5,000 SOL at $100, and as much worth of the token
    const set = (t: boolean) => { own(t); vaults.forEach((v) => v.writeBigUInt64LE(t ? 5_000_000_000_000n : 50_000_000_000n, 64)); };
    set(there); w.add({ mint, pools: [{ dex, address: at, liq: there ? FULL : FULL / 100, account: { owner: programOf(dex), data: d } }] }); c.fund(mint); return { mint, set };
  }
  const go = (mint: string, quote = false, f: typeof fetch = n.fetch, now = NOW) => registerFeed({ conn: c.conn, admin: c.admin, ids: { program: c.program, set: c.set }, send: c.send, fetch: w.fetch, now: () => now, owners: { check: (p, m) => checkOwners(p, f, now, OWNERS_NOW_MS, m) } } as Deps, mint, "a", quote);
  /** the first reason; the second is about the feed's rent that is paid already */ const reason = (r: unknown) => (r as { reasons?: string[] }).reasons?.[0];
  it("he is there: refused for him. He takes it out and asks again at once: what is left decides, not what a service said before", async () => {
    const a = made(); expect(reason(await go(a.mint))).toMatch(/^One owner has most of the pool/); a.set(false); const r = await go(a.mint); expect(r.status).toBe("refused"); expect(c.sent).toHaveLength(0);
    resetCollectCache(); resetFeedLog(); resetRegistrar(); resetOwners(); w = new World(); c = new Chain(); n = new Node(); const b = made(false), fresh = await go(b.mint); expect(fresh.status, "the same pool, seen for the first time when he is gone").toBe("refused"); expect(reason(r)).toBe(reason(fresh)); expect(reason(r)).not.toMatch(/owner/);
  });
  it("he takes it out during the look that he has begun himself, after whichever question: never a feed", async () => {
    let asks = 0; const count = made(); await go(count.mint, false, (async (u: string, i: RequestInit) => { asks++; return n.fetch(u, i); }) as typeof fetch); expect(asks).toBeGreaterThan(5);
    for (let k = 1; k <= 2 * asks; k++) {
      resetCollectCache(); resetFeedLog(); resetRegistrar(); resetOwners(); w = new World(); c = new Chain(); n = new Node(); const a = made(); let q = 0;
      const f = (async (u: string, i: RequestInit) => { const r = await n.fetch(u, i); if (++q === k) a.set(false); return r; }) as typeof fetch; expect((await go(a.mint, false, f)).status, `after question ${k}`).toBe("refused"); expect(c.sent).toHaveLength(0);
      a.set(false); expect((await go(a.mint, false, n.fetch)).status, `... and a moment later, ${k}`).toBe("refused"); expect(c.sent).toHaveLength(0);
    }
  });
});
