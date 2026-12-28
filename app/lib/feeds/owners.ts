/**
 * Who can empty a pool (Khubair, 27 Dec: no token whose price pool somebody can empty). For a pool: how much of what counts of it near its price (depth.ts) STAYS when its largest
 * owner takes everything out, and when the three largest do. What is burnt or locked for good has no owner and always stays. rules.ts says how much is enough.
 *
 * WHO IS AN OWNER
 * - Orca, Raydium concentrated, Meteora DAMM v2: the wallet that holds the position's NFT. An NFT that is burnt: nobody.
 * - PumpSwap, Raydium v4 and CPMM: who holds the pool's LP tokens. Those that were issued and exist no more are burnt.
 * - A multisig, a managed vault, a lock that ends, a program we do not know: ONE owner. Somebody can take all of it out.
 * - A farm that only its stakers can take from (Raydium's): its stakers.
 * NOT SEEN: one person with several wallets, and in ordinary pools anybody behind the 20 largest holders (each of them holds less than the last that is seen).
 * READ ONLY, on the mainnet read RPC. What cannot be read is "cannot check now", never a pass and never a refusal.
 */
import { PublicKey } from "@solana/web3.js";
import { mainnetRpc, POOL_PROGRAMS, UpstreamError, type Account, type Fetch } from "./collect";
import { BAND, depthLiquidity, type Tick } from "./depth";
import type { Stays } from "./rules";
import { readU64LE } from "@/lib/u64le";

/** an answer is good for this long; an older one still counts while a new one cannot be had, up to OWNERS_STALE_MS */
export const OWNERS_MS = 6 * 3_600_000, OWNERS_STALE_MS = 48 * 3_600_000;
/** a check that failed is not tried again before this */
const REST_MS = 5_000;
/** positions whose holder the one big question does not name are asked one by one: the largest first, so many at most */
const ONE_BY_ONE = 60, AT_ONCE = 8;
/** ... and with more than this part of the money without a name nothing is said */
const UNNAMED = 0.05;
const NAMES_A_CALL = 1_000, KEPT = 5_000;
const BYTES = 16_000_000, WAIT_MS = 15_000;

/** nobody holds the keys of these: the address where tokens are burnt, the system program, and what Raydium's lock program keeps for good (LP tokens; positions) */
const NOBODY = new Set(["1nc1nerator11111111111111111111111111111111", "11111111111111111111111111111111", "3f7GcQFG397GAaEnv51zR6tsTVihYRydnydDD1cXekxH", "kN1kEznaF5Xbd8LYuqtEFcxzWSBk5Fv6ygX6SqEGJVy"]);
/** Raydium's farm program: where its farm names the vault of staked LP tokens; a staker's record names the farm at 8, the staker at 40 and what is staked at 72 */
const FARM = "EhhTKczWMGQt46ynNeRX1WfeagwwJd7ufHvCDjRxjo5Q", FARM_VAULT = 16;
/** the LP mint of an ordinary pool and how many LP tokens it has issued */
const LP: Record<string, [mint: number, issued: number]> = { r4: [464, 720], rc: [136, 333], ps: [107, 203] };

const u128 = (d: Uint8Array, o: number): bigint => readU64LE(d, o) + (readU64LE(d, o + 8) << 64n);
const pk = (d: Uint8Array, o: number): string => new PublicKey(d.subarray(o, o + 32)).toBase58();
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const list = (v: unknown): unknown[] => { if (!Array.isArray(v)) throw new UpstreamError("mainnet RPC: unexpected answer"); return v; };
const bytes = (a: unknown): Buffer => Buffer.from(String((obj(a).data as unknown[] | undefined)?.[0] ?? ""), "base64");
const same = (offset: number, key: string) => ({ memcmp: { offset, bytes: key } });

/** null = nobody (burnt, or locked for good) */
type Owner = string | null;
type Ask = (method: string, params: unknown) => Promise<unknown>;

const accountsOf = async (ask: Ask, keys: string[]): Promise<(Account | null)[]> => {
  const out: (Account | null)[] = [];
  for (let i = 0; i < keys.length; i += 100) {
    const part = keys.slice(i, i + 100), v = list(obj(await ask("getMultipleAccounts", [part, { encoding: "base64" }])).value);
    if (v.length !== part.length) throw new UpstreamError("mainnet RPC: unexpected answer");
    out.push(...v.map((a) => (a ? { owner: String(obj(a).owner), data: bytes(a) } : null)));
  }
  return out;
};
const ofProgram = async (ask: Ask, program: string, filters: object[], from: number, length: number): Promise<{ key: string; data: Buffer }[]> =>
  list(await ask("getProgramAccounts", [program, { encoding: "base64", filters, dataSlice: { offset: from, length } }])).map((x) => ({ key: String(obj(x).pubkey), data: bytes(obj(x).account) })).filter((x) => x.data.length === length);

/** `parts`: who can take which part of the whole (all of it together = 1; what is missing belongs to nobody) */
export function staysOf(parts: readonly [Owner, number][]): Stays {
  const by = new Map<string, number>();
  for (const [o, part] of parts) if (o !== null && !NOBODY.has(o)) by.set(o, (by.get(o) ?? 0) + part);
  const top = [...by.values()].sort((a, b) => b - a), left = (n: number) => Math.min(1, Math.max(0, 1 - top.slice(0, n).reduce((s, x) => s + x, 0)));
  return { one: left(1), three: left(3) };
}

/** who holds the position NFTs, for the positions sorted by what they are worth. A node with the asset API names nearly all of them in one answer */
async function holders(ask: Ask, positions: { nft: string; worth: number }[]): Promise<Map<string, Owner>> {
  const out = new Map<string, Owner>(), whole = positions.reduce((s, p) => s + p.worth, 0);
  for (let i = 0; i < positions.length; i += NAMES_A_CALL) {
    // without that API (another node): all of them one by one, and if those are too many nothing is said
    const rows = await ask("getAssetBatch", { ids: positions.slice(i, i + NAMES_A_CALL).map((p) => p.nft) }).catch(() => []);
    for (const r of Array.isArray(rows) ? rows : []) { const owner = obj(obj(r).ownership).owner, id = obj(r).id; if (typeof owner === "string" && owner && typeof id === "string" && obj(r).burnt !== true) out.set(id, owner); }
  }
  const rest = positions.filter((p) => !out.has(p.nft)), asked = rest.slice(0, ONE_BY_ONE);
  if (rest.slice(ONE_BY_ONE).reduce((s, p) => s + p.worth, 0) > UNNAMED * whole) throw new UpstreamError("mainnet RPC: too many positions without a named holder");
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let p = asked.shift(); p; p = asked.shift()) {
      const at = list(obj(await ask("getTokenLargestAccounts", [p.nft])).value).find((x) => obj(x).amount !== "0");
      if (!at) { out.set(p.nft, null); continue; }
      const [a] = await accountsOf(ask, [String(obj(at).address)]);
      if (!a || a.data.length < 72) throw new UpstreamError("mainnet RPC: a holder that cannot be read");
      out.set(p.nft, pk(a.data, 32));
    }
  }));
  return out;
}

/** a small position whose holder nobody named has an owner of its own */
const named = (who: Map<string, Owner>, nft: string): Owner => { const o = who.get(nft); return o === undefined ? `? ${nft}` : o; };
/** a pool whose shares are tokens */
async function ofShares(ask: Ask, dex: string, d: Buffer): Promise<Stays> {
  const [m, i] = LP[dex]!, mint = pk(d, m), [a] = await accountsOf(ask, [mint]);
  if (!a || a.data.length < 44) throw new UpstreamError("mainnet RPC: LP mint that cannot be read");
  const supply = Number(readU64LE(a.data, 36)), whole = Math.max(Number(readU64LE(d, i)), supply);
  if (!(whole > 0)) return { one: 0, three: 0 };
  if (!supply) return { one: 1, three: 1 };
  const top = list(obj(await ask("getTokenLargestAccounts", [mint])).value).map(obj).filter((x) => x.amount !== "0"), at = await accountsOf(ask, top.map((x) => String(x.address)));
  const parts = await Promise.all(top.map(async (x, n): Promise<[Owner, number][]> => {
    const h = at[n]; if (!h || h.data.length < 72) throw new UpstreamError("mainnet RPC: a holder that cannot be read");
    const owner = pk(h.data, 32), part = Number(x.amount) / whole;
    // a farm is worth a look where it would decide
    return part < 0.1 || NOBODY.has(owner) || PublicKey.isOnCurve(new PublicKey(owner).toBytes()) ? [[owner, part]] : (await stakers(ask, String(x.address), part, Number(x.amount))) ?? [[owner, part]];
  }));
  return staysOf(parts.flat());
}
/** the stakers behind a farm's vault; null = this is no farm we know, or its records do not add up to what lies in it */
async function stakers(ask: Ask, vault: string, part: number, held: number): Promise<[Owner, number][] | null> {
  const [farm] = await ofProgram(ask, FARM, [same(FARM_VAULT, vault)], 0, 0); if (!farm) return null;
  const rows = (await ofProgram(ask, FARM, [same(8, farm.key)], 40, 40)).map((r): [Owner, number] => [pk(r.data, 0), Number(readU64LE(r.data, 32))]), sum = rows.reduce((s, r) => s + r[1], 0);
  return Math.abs(sum / held - 1) > 0.01 ? null : rows.map(([o, n]) => [o, (part * n) / sum]);
}

/** Meteora DAMM v2: every position reaches over all of the pool's range, so a part of the liquidity is that part of the pool. The pool itself says what is locked for good */
async function ofDamm(ask: Ask, pool: string, a: Account): Promise<Stays> {
  const whole = Number(u128(a.data, 360)); if (!(whole > 0)) return { one: 0, three: 0 };
  // what is locked for a time (168) can be taken out one day, so it is its owner's like the rest
  const all = (await ofProgram(ask, a.owner, [{ dataSize: 408 }, same(8, pool)], 40, 144)).map((p) => ({ nft: new PublicKey(p.data.subarray(0, 32)), worth: Number(u128(p.data, 112)) + Number(u128(p.data, 128)) })).filter((p) => p.worth > 0).sort((x, y) => y.worth - x.worth);
  const top = all.slice(0, 300), at = await accountsOf(ask, top.map((p) => PublicKey.findProgramAddressSync([Buffer.from("position_nft_account"), p.nft.toBuffer()], new PublicKey(a.owner))[0].toBase58()));
  // an NFT that was sent on lies somewhere else: its holder is asked for
  const moved = await holders(ask, top.flatMap((p, i) => ((at[i]?.data.length ?? 0) < 72 ? [{ nft: p.nft.toBase58(), worth: p.worth }] : []))), mine = (i: number): Owner => ((at[i]?.data.length ?? 0) < 72 ? named(moved, top[i]!.nft.toBase58()) : pk(at[i]!.data, 32));
  // each of the rest is smaller than the last that was looked at
  return staysOf(top.map((p, i): [Owner, number] => [mine(i), p.worth / whole]));
}

/** where a position names its pool, its NFT, its liquidity and its two ticks */
const POSITION = { wp: { size: 216, pool: 8, nft: 40, liquidity: 72, low: 88, high: 92, tick: 81, root: 65 }, rl: { size: 281, pool: 41, nft: 9, liquidity: 81, low: 73, high: 77, tick: 269, root: 253 } } as const;
const BAND_TICKS = Math.ceil(Math.log(BAND) / Math.log(1.0001));
interface Position { nft: string; key: string; l: bigint; low: number; high: number; worth: number }
/** a concentrated pool: its depth near the price is worked out again without the positions of the owner, so what lies elsewhere helps nobody */
async function ofPositions(ask: Ask, dex: "wp" | "rl", pool: string, a: Account): Promise<Stays> {
  const L = POSITION[dex], now = a.data.readInt32LE(L.tick), from = Math.min(L.nft, L.pool), to = Math.max(L.high + 4, L.liquidity + 16);
  const near = (await ofProgram(ask, a.owner, [{ dataSize: L.size }, same(L.pool, pool)], from, to - from)).map(({ key, data: d }): Position => {
    const p = { key, nft: pk(d, L.nft - from), l: u128(d, L.liquidity - from), low: d.readInt32LE(L.low - from), high: d.readInt32LE(L.high - from) }, root = (t: number) => 1.0001 ** ((Math.min(now + BAND_TICKS, Math.max(now - BAND_TICKS, t)) - now) / 2), [x, y] = [root(p.low), root(p.high)];
    return { ...p, worth: Number(p.l) * ((y > 1 ? 1 / Math.max(x, 1) - 1 / y : 0) + (x < 1 ? Math.min(y, 1) - x : 0)) };
  }).filter((p) => p.l > 0n && p.worth > 0).sort((x, y) => y.worth - x.worth);
  if (!near.length) return { one: 0, three: 0 };
  const depth = (ps: Position[]): number => {
    const ticks = new Map<number, bigint>(); let at = 0n;
    for (const p of ps) { ticks.set(p.low, (ticks.get(p.low) ?? 0n) + p.l); ticks.set(p.high, (ticks.get(p.high) ?? 0n) - p.l); if (p.low <= now && now < p.high) at += p.l; }
    return Number(depthLiquidity(dex, a, u128(a.data, L.root), at, [...ticks] as Tick[]));
  };
  const whole = depth(near); if (!(whole > 0)) return { one: 0, three: 0 };
  // Orca: a position locked for good has an account that says so (its pool at 72, the position at 8)
  const locked = dex === "wp" ? new Set((await ofProgram(ask, a.owner, [{ dataSize: 241 }, same(72, pool)], 8, 32)).map((x) => pk(x.data, 0))) : new Set<string>();
  const who = await holders(ask, near.filter((p) => !locked.has(p.key))), by = new Map<string, Position[]>();
  for (const p of near) { const o = locked.has(p.key) ? null : named(who, p.nft); if (o !== null && !NOBODY.has(o)) by.set(o, [...(by.get(o) ?? []), p]); }
  // who could take most: by what lies near the price, and by what lies at it
  const sum = (ps: Position[], f: (p: Position) => number) => ps.reduce((s, p) => s + f(p), 0), at = (p: Position) => (p.low <= now && now < p.high ? Number(p.l) : 0);
  const most = (f: (p: Position) => number) => [...by].map(([o, ps]) => [o, sum(ps, f)] as const).sort((x, y) => y[1] - x[1]).slice(0, 8).map(([o]) => o);
  const without = (out: string[]) => { const gone = new Set(out.flatMap((o) => by.get(o)!)); return depth(near.filter((p) => !gone.has(p))) / whole; };
  const alone = [...new Set([...most((p) => p.worth), ...most(at)])].map((o) => [o, without([o])] as const).sort((x, y) => x[1] - y[1]);
  return { one: alone[0]?.[1] ?? 1, three: alone.length ? without(alone.slice(0, 3).map(([o]) => o)) : 1 };
}

export async function readStays(pool: string, f: Fetch = fetch): Promise<Stays> {
  const ask: Ask = (method, params) => mainnetRpc(method, params, f, BYTES, WAIT_MS), [a] = await accountsOf(ask, [pool]), dex = a ? POOL_PROGRAMS[a.owner]?.dex : undefined;
  if (!a || !dex || dex === "md") throw new UpstreamError("mainnet RPC: a pool that cannot be read");
  return dex === "wp" || dex === "rl" ? ofPositions(ask, dex, pool, a) : dex === "m2" ? ofDamm(ask, pool, a) : ofShares(ask, dex, a.data);
}

interface Known { at: number; stays?: Stays; going?: Promise<Stays>; failedAt?: number }
const known = new Map<string, Known>();
export const resetOwners = (): void => known.clear();
/** what is known of a pool's owners without asking anybody; undefined = nothing yet */
export const knownStays = (pool: string, now = Date.now()): Stays | undefined => { const k = known.get(pool); return k?.stays && now - k.at < OWNERS_STALE_MS ? k.stays : undefined; };
/** a pool's owners: the kept answer, or a check that all who ask meanwhile share. It goes on when nobody waits any more */
export function checkOwners(pool: string, f: Fetch = fetch, now = Date.now(), /** as old may a kept answer be */ most = OWNERS_MS): Promise<Stays> {
  const k: Known = known.get(pool) ?? { at: 0 };
  if (k.stays && now - k.at < most) return Promise.resolve(k.stays);
  const old = (e: unknown): Stays => { if (k.stays && now - k.at < OWNERS_STALE_MS) return k.stays; throw e; };
  if (k.going) return k.going.catch(old);
  if (k.failedAt !== undefined && now - k.failedAt < REST_MS) return Promise.reject(new UpstreamError("mainnet RPC: the owners could not be read a moment ago")).catch(old);
  k.going = readStays(pool, f).then((stays) => { k.stays = stays; k.at = now; k.failedAt = undefined; return stays; }, (e: unknown) => { k.failedAt = now; throw e; }).finally(() => { k.going = undefined; });
  known.delete(pool); known.set(pool, k);
  if (known.size > KEPT) known.delete(known.keys().next().value!);
  return k.going.catch(old);
}
