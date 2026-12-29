/**
 * Who can empty a pool (Khubair, 27 Dec: no token whose price pool somebody can empty). For a pool: how much of what counts of it near its price (depth.ts) STAYS when its largest
 * owner takes everything out, and when the three largest do. What is burnt or locked for good has no owner and always stays. rules.ts says how much is enough.
 *
 * WHO IS AN OWNER
 * - Orca, Raydium concentrated, Meteora DAMM v2: the wallet that holds the position's NFT. An NFT that is burnt: nobody.
 * - PumpSwap, Raydium v4 and CPMM: who holds the pool's LP tokens. Those that were issued and exist no more are burnt.
 * - A multisig, a managed vault, a lock that ends, a program we do not know: ONE owner. Somebody can take all of it out.
 * - A farm that only its stakers can take from (Raydium's): its stakers, each with what the farm's records say. What lies in it and is in no record is nobody's we know: it was not counted.
 * WHAT COULD NOT BE COUNTED is never nobody's: it counts as the largest owner's (`one`, `three`), and what it would be without it is said beside that (`seen`), so that the page can say which it was.
 * PRICE, MONEY AND OWNERS COME FROM ONE LOOK (rules.ts Look): what lies in the pool is read with it, from the pool's own accounts, and no share is multiplied with what an asker believes is there.
 * AN ANSWER HOLDS FOR THE POOL AS IT WAS: it is kept with the pool's price and depth, and used only while both are about the same (checkOwners).
 * AN ANSWER WITHOUT ITS DATA is no answer: LP tokens, liquidity and position NFTs that are there have somebody who holds them. A node that names less than half of them has not counted them, and nothing is said.
 * WHAT IT IS FOR. The rule keeps out pools that one owner, or three, can empty as they stand when they are looked at. It protects against pools that are so by nature, not against somebody who hides his
 * share or moves money for it; what protects traders then is the limit of the market, the pause by the watch and the word on the page.
 * NOT SEEN: one person with several wallets.
 * READ ONLY, on the mainnet read RPC. A question that fails is "cannot check now", never a pass and never a refusal.
 */
import { PublicKey } from "@solana/web3.js";
import { atPrice, mainnetRpc, POOL_PROGRAMS, quoteAtPrice, UpstreamError, type Account, type Fetch } from "./collect";
import { BAND, depthLiquidity, readTicks, TICK_SLICE, tickArrayKeys, type Tick } from "./depth";
import { counted, type Look, type Part, type PoolFact, type Stays } from "./rules";
import { QUOTES, type DexCode, type QuoteCode } from "./user-policy";
import { readU64LE } from "@/lib/u64le";

/** a kept answer is good for this long in a list of tokens, and for this long where a feed is made or a market starts on one. Older ones are never used, whatever a new look says or does not say */
export const OWNERS_MS = 6 * 3_600_000, OWNERS_NOW_MS = 10 * 60_000;
/** the price and the depth of a pool */
export interface Mark { price: number; depth: number }
/** "about the same": who owns what lies near the price depends on where the price is, and how much an owner's part is on what the others have in it */
const PRICE_NEAR = 0.05, DEPTH_NEAR = 0.1;
export const markOf = (p: PoolFact): Mark | undefined => (p.priceUsd > 0 ? { price: p.priceUsd, depth: counted(p) } : undefined);
/** a check that failed is not tried again before this */
const REST_MS = 5_000;
/** a look that is out is shared with those who ask until it is so old: also "a new look" can have begun so long ago */
export const SHARED_MS = 30_000;
/** positions whose holder the one big question does not name are asked one by one: the largest first, so many at most. And so many questions at once */
const ONE_BY_ONE = 60, AT_ONCE = 8;
/** ... and when that question failed, and more than this part of the money is without a name, nothing is said */
const UNNAMED = 0.05;
/** the smallest holders need no look when together they have no more than this, of each thing that is counted (Position): nobody is asked for them, and they count as not found out. And so many accounts at most are looked at */
const TOO_SMALL = 0.005, LOOKED_AT = 3_000;
/** the least that an answer has to account for of what the chain says there is */
const HALF = 0.5;
/** vaults with at least this part of the LP tokens may be a farm's: the largest so many are asked for their stakers */
const FARM_FROM = 0.001, FARMS = 20;
const NAMES_A_CALL = 1_000, KEPT = 5_000;
const BYTES = 16_000_000, WAIT_MS = 15_000;

/** nobody holds the keys of these: the address where tokens are burnt, the system program, and what Raydium's lock program keeps for good (LP tokens; positions) */
const NOBODY = new Set(["1nc1nerator11111111111111111111111111111111", "11111111111111111111111111111111", "3f7GcQFG397GAaEnv51zR6tsTVihYRydnydDD1cXekxH", "kN1kEznaF5Xbd8LYuqtEFcxzWSBk5Fv6ygX6SqEGJVy"]);
/** Raydium's farm program: where its farm names the vault of staked LP tokens; a staker's record names the farm at 8, the staker at 40 and what is staked at 72 */
const FARM = "EhhTKczWMGQt46ynNeRX1WfeagwwJd7ufHvCDjRxjo5Q", FARM_VAULT = 16;
const TOKEN = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
/** the LP mint of an ordinary pool and how many LP tokens it has issued */
const LP: Record<string, [mint: number, issued: number]> = { r4: [464, 720], rc: [136, 333], ps: [107, 203] };

/** where a pool names its two vaults, in the order of its two mints; and what of them is not the pool's any more: fees that its program has set aside (the first mint's, the second's 8 bytes on) */
const VAULTS: Record<string, [number, number]> = { wp: [133, 213], rl: [137, 169], m2: [232, 264], ps: [139, 171], rc: [72, 104], r4: [336, 368] }, ASIDE: Record<string, number[]> = { rc: [341, 357, 397], r4: [192] };

const u128 = (d: Uint8Array, o: number): bigint => readU64LE(d, o) + (readU64LE(d, o + 8) << 64n);
const pk = (d: Uint8Array, o: number): string => new PublicKey(d.subarray(o, o + 32)).toBase58();
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const list = (v: unknown): unknown[] => { if (!Array.isArray(v)) throw new UpstreamError("mainnet RPC: unexpected answer"); return v; };
const bytes = (a: unknown): Buffer => Buffer.from(String((obj(a).data as unknown[] | undefined)?.[0] ?? ""), "base64");
const same = (offset: number, key: string) => ({ memcmp: { offset, bytes: key } });

/** null = nobody (burnt, or locked for good); undefined = could not be found out */
type Owner = string | null | undefined;
type Ask = (method: string, params: unknown) => Promise<unknown>;

/** the same for each, some at a time, answers in the order of the questions */
const each = async <T, R>(all: readonly T[], f: (x: T, i: number) => Promise<R>): Promise<R[]> => {
  const out: R[] = new Array(all.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, all.length) }, async () => { for (let i = next++; i < all.length; i = next++) out[i] = await f(all[i]!, i); }));
  return out;
};
/** `length`: only the beginning of each */
const accountsOf = async (ask: Ask, keys: string[], length?: number): Promise<(Account | null)[]> => {
  const parts = Array.from({ length: Math.ceil(keys.length / 100) }, (_, i) => keys.slice(100 * i, 100 * i + 100));
  return (await each(parts, async (part) => {
    const v = list(obj(await ask("getMultipleAccounts", [part, { encoding: "base64", ...(length ? { dataSlice: { offset: 0, length } } : {}) }])).value);
    if (v.length !== part.length) throw new UpstreamError("mainnet RPC: unexpected answer");
    return v.map((a) => (a ? { owner: String(obj(a).owner), data: bytes(a) } : null));
  })).flat();
};
const ofProgram = async (ask: Ask, program: string, filters: object[], from: number, length: number): Promise<{ key: string; data: Buffer }[]> =>
  list(await ask("getProgramAccounts", [program, { encoding: "base64", filters, dataSlice: { offset: from, length } }])).map((x) => ({ key: String(obj(x).pubkey), data: bytes(obj(x).account) })).filter((x) => x.data.length === length);

const FINE = 1e-6;
/** `left(without)`: how much stays without the largest one or three, and without what is not known or (`all`) with it; `money`: how much of the pool's money, where that is another part */
const answer = (left: (owners: 1 | 3, all: boolean) => number, unseen: boolean, money?: (all: boolean) => number): Stays => {
  const part = (x: number) => Math.min(1, Math.max(0, x)), at = (all: boolean): Part => ({ one: part(left(1, all)), three: part(left(3, all)), ...(money ? { money: part(money(all)) } : {}) });
  return unseen ? { ...at(false), seen: at(true) } : at(true);
};
/** `parts`: who can take which part of the whole (all of it together = 1; what is missing belongs to nobody). `unseen`: a part that nobody was found for */
export function staysOf(parts: readonly (readonly [Owner, number])[], unseen = 0): Stays {
  const by = new Map<string, number>(); let not = Math.max(0, unseen);
  for (const [o, part] of parts) if (o === undefined) not += part; else if (o !== null && !NOBODY.has(o)) by.set(o, (by.get(o) ?? 0) + part);
  const top = [...by.values()].sort((a, b) => b - a), sum = (n: number) => top.slice(0, n).reduce((s, x) => s + x, 0);
  return answer((n, all) => 1 - sum(n) - (all ? 0 : not), not > FINE);
}

/**
 * Who holds the position NFTs, for the positions sorted by what they are worth: the largest first. `worth`: of each thing that is counted (Position), so that a name that is missing counts where it matters. A node with the asset API names nearly all of them in one answer; an NFT that is not in the answer here is one nobody
 * was found for. That API names the last holder of a burnt one too: whether it is burnt the mint says, there is none of it and nobody can make another
 */
async function holders(ask: Ask, positions: { nft: string; worth: readonly number[] }[]): Promise<Map<string, Owner>> {
  const out = new Map<string, Owner>(), sum = (ps: typeof positions, i: number) => ps.reduce((s, p) => s + p.worth[i]!, 0), without = (ps = positions) => ps.filter((p) => !out.has(p.nft)), parts: { ps: typeof positions; none: boolean }[] = [];
  for (let i = 0; i < positions.length; i += NAMES_A_CALL) {
    // without that API (another node): all of them one by one, and if those are too many nothing is said
    const ps = positions.slice(i, i + NAMES_A_CALL), rows = await ask("getAssetBatch", { ids: ps.map((p) => p.nft) }).catch(() => null); parts.push({ ps, none: !Array.isArray(rows) });
    for (const r of Array.isArray(rows) ? rows : []) { const owner = obj(obj(r).ownership).owner, id = obj(r).id; if (typeof owner === "string" && owner && typeof id === "string" && obj(r).burnt !== true) out.set(id, owner); }
  }
  const rest = without().slice(0, LOOKED_AT), mints = await accountsOf(ask, rest.map((p) => p.nft), 82), there = new Set<string>();
  rest.forEach((p, i) => { const m = mints[i]?.data; if (!m || m.length < 82) return; if (readU64LE(m, 36) > 0n) there.add(p.nft); else if (m.readUInt32LE(0) === 0) out.set(p.nft, null); });
  const asked = without().filter((p) => there.has(p.nft)).slice(0, ONE_BY_ONE), named = new Set(asked);
  // an answer that leaves out most of the NFTs that are there is that of a node without the data. A few that it leaves out are somebody's whom we do not see
  const failed = parts.some(({ ps, none }) => none || without(ps).length > HALF * ps.length), enough = (left: typeof positions) => { if (failed && positions[0]?.worth.some((_, i) => sum(left, i) > UNNAMED * sum(positions, i))) throw new UpstreamError("mainnet RPC: too many positions without a named holder"); };
  enough(without().filter((p) => !named.has(p)));
  await each(asked, async (p) => {
    const at = list(obj(await ask("getTokenLargestAccounts", [p.nft])).value).find((x) => obj(x).amount !== "0"); if (!at) return;
    const [a] = await accountsOf(ask, [String(obj(at).address)]);
    if (!a || a.data.length < 72) throw new UpstreamError("mainnet RPC: a holder that cannot be read");
    out.set(p.nft, pk(a.data, 32));
  });
  enough(without());
  return out;
}

const tooLarge = (e: unknown): boolean => e instanceof UpstreamError && /answer too large$/.test(e.message);
/** a pool whose shares are tokens */
async function ofShares(ask: Ask, dex: string, d: Buffer): Promise<Stays> {
  const [m, i] = LP[dex]!, mint = pk(d, m), [a] = await accountsOf(ask, [mint]);
  if (!a || a.data.length < 44) throw new UpstreamError("mainnet RPC: LP mint that cannot be read");
  const supply = Number(readU64LE(a.data, 36)), whole = Math.max(Number(readU64LE(d, i)), supply);
  if (!(whole > 0)) return { one: 0, three: 0 };
  if (!supply) return { one: 1, three: 1 };
  const first = list(obj(await ask("getTokenLargestAccounts", [mint])).value).map(obj).filter((x) => x.amount !== "0"), sum = (rows: { n: number }[]) => rows.reduce((s, r) => s + r.n, 0), none = () => new UpstreamError("mainnet RPC: LP tokens without holders");
  if (!first.length) throw none();
  let rows = first.map((x) => ({ at: String(x.address), n: Number(x.amount), owner: "" }));
  // the 20 largest accounts are all that this question names, and one owner can have a hundred small ones: unless next to nothing is left, everybody is counted
  const everybody = supply - sum(rows) <= TOO_SMALL * whole ? null : await ofProgram(ask, a.owner, [...(a.owner === TOKEN ? [{ dataSize: 165 }] : []), same(0, mint)], 32, 40).catch((e: unknown) => { if (tooLarge(e)) return null; throw e; });
  if (everybody) { rows = everybody.map((x) => ({ at: x.key, n: Number(readU64LE(x.data, 32)), owner: pk(x.data, 0) })).filter((x) => x.n > 0); if (sum(rows) < HALF * supply) throw none(); }
  else { const at = await accountsOf(ask, rows.map((x) => x.at)); rows.forEach((x, n) => { const h = at[n]; if (!h || h.data.length < 72) throw new UpstreamError("mainnet RPC: a holder that cannot be read"); x.owner = pk(h.data, 32); }); }
  // what somebody has in a farm is added to what they hold themselves, so a small farm can decide too
  const vaults = new Set(rows.filter((x) => x.n >= FARM_FROM * whole && !NOBODY.has(x.owner) && !PublicKey.isOnCurve(new PublicKey(x.owner).toBytes())).sort((x, y) => y.n - x.n).slice(0, FARMS).map((x) => x.at));
  const parts = await each(rows, async ({ at, n, owner }): Promise<[Owner, number][]> => (vaults.has(at) && (await stakers(ask, at, n / whole, n))) || [[owner, n / whole]]);
  return staysOf(parts.flat(), (supply - sum(rows)) / whole);
}
/**
 * the stakers behind a farm's vault; null = this is no farm we know. Anybody can send LP tokens into such a vault, and nobody gets them out again: they are in no record, and say nothing about the
 * others. So each record counts for itself, and what no record names was not counted. Records of more than there is: whoever comes first can take theirs in full
 */
async function stakers(ask: Ask, vault: string, part: number, held: number): Promise<[Owner, number][] | null> {
  const farms = await ofProgram(ask, FARM, [same(FARM_VAULT, vault)], 0, 0); if (!farms.length) return null;
  const rows = (await each(farms, (farm) => ofProgram(ask, FARM, [same(8, farm.key)], 40, 40))).flat().map((r): [Owner, number] => [pk(r.data, 0), Number(readU64LE(r.data, 32))]), rest = held - rows.reduce((s, r) => s + r[1], 0);
  return [...rows.map(([o, n]): [Owner, number] => [o, (part * Math.min(n, held)) / held]), ...(rest > 0 ? [[undefined, (part * rest) / held] as [Owner, number]] : [])];
}

/** Meteora DAMM v2: every position reaches over all of the pool's range, so a part of the liquidity is that part of the pool. The pool itself says what is locked for good */
async function ofDamm(ask: Ask, pool: string, a: Account): Promise<Stays> {
  const whole = Number(u128(a.data, 360)); if (!(whole > 0)) return { one: 0, three: 0 };
  // what is locked for a time (168) can be taken out one day, so it is its owner's like the rest
  const all = (await ofProgram(ask, a.owner, [{ dataSize: 408 }, same(8, pool)], 40, 144)).map((p) => ({ nft: new PublicKey(p.data.subarray(0, 32)), worth: Number(u128(p.data, 112)) + Number(u128(p.data, 128)) })).filter((p) => p.worth > 0).sort((x, y) => y.worth - x.worth);
  // one owner can have a thousand small ones: they are looked at until next to nothing is left
  let left = all.reduce((s, p) => s + p.worth, 0), n = 0; const open = whole - Number(u128(a.data, 552)), missing = open - left; if (left < HALF * open) throw new UpstreamError("mainnet RPC: a pool without its positions"); while (n < Math.min(all.length, LOOKED_AT) && left > TOO_SMALL * whole) left -= all[n++]!.worth;
  const top = all.slice(0, n), at = await accountsOf(ask, top.map((p) => PublicKey.findProgramAddressSync([Buffer.from("position_nft_account"), p.nft.toBuffer()], new PublicKey(a.owner))[0].toBase58()), 72);
  // an NFT that was sent on lies somewhere else, and the account where it was is empty or gone: its holder is asked for
  const here = at.map((x) => (x && x.data.length >= 72 && readU64LE(x.data, 64) > 0n ? pk(x.data, 32) : null)), moved = await holders(ask, top.flatMap((p, i) => (here[i] ? [] : [{ nft: p.nft.toBase58(), worth: [p.worth] }])));
  return staysOf(top.map((p, i) => [here[i] ?? moved.get(p.nft.toBase58()), p.worth / whole] as const), (left + Math.max(0, missing)) / whole);
}

/** where a position names its pool, its NFT, its liquidity and its two ticks */
const POSITION = { wp: { size: 216, pool: 8, nft: 40, liquidity: 72, low: 88, high: 92, tick: 81, root: 65, states: 49 }, rl: { size: 281, pool: 41, nft: 9, liquidity: 81, low: 73, high: 77, tick: 269, root: 253, states: 237 } } as const;
const BAND_TICKS = Math.ceil(Math.log(BAND) / Math.log(1.0001));
/**
 * `worth`: what is in it of the three things that are counted: of the liquidity near the price, of all the money below the price, and of all the money above it. Each is weighed against the same thing of all
 * the others and never one against another: the thinner side bounds what the pool counts for (holdsOf), and a position that is nothing beside the other side can be most of that one
 */
interface Position { nft: string; key: string; l: number; low: number; high: number; worth: readonly [near: number, below: number, above: number] }
/** the questions of one look come one after the other. A pool that is another one after the last than it was at the first belongs to no answer */
class Moved extends UpstreamError { constructor() { super("mainnet RPC: the pool moved while it was looked at"); } }
const near2 = (a: bigint, b: bigint): boolean => near(Number(a), Number(b), DEPTH_NEAR);
/** the pool states more liquidity at its price than its positions add up to: this part may be the difference of two reads */
const TWO_READS = 0.01;
/**
 * How much stays of a concentrated pool, as depth.ts counts it: the liquidity from the price to any point within the band, evened out over that way, down and up, and the least of all those. For one
 * such point what an owner takes is a plain sum. So for each point the largest owners OF THAT POINT are taken off, and the least of what is left is the answer: who holds one side only, or three who
 * hold it together, is found however small they are in the rest of the pool.
 * ITS MONEY is counted as holdsOf counts the pool's: what that liquidity stands for, and no more than lies in the positions on either side, wherever they reach (a wide position has far more money in the
 * pool for the same liquidity than a narrow one). Either side is one more such plain sum, so the same least is what the pool counts for WITHOUT the positions of any one owner.
 * `who`: undefined = not found out; `unseen`: liquidity that no position explains, taken to lie everywhere. `vaults`: what lies in the pool's two vaults. That is more than the positions add up to: fees that nobody
 * has fetched yet. They are counted with the pool (holdsOf), but nobody trades against them: they are never part of what stays
 */
export function staysNear(root: number, now: number, ps: readonly Pick<Position, "l" | "low" | "high">[], who: readonly Owner[], unseen = 0, vaults?: Sides): Stays {
  const far = Math.sqrt(BAND), rootAt = (t: number) => 1.0001 ** (t / 2), a = ps.map((p) => rootAt(p.low)), b = ps.map((p) => rootAt(p.high));
  const points = [...new Set([root, root / far, root * far, ...a, ...b])].filter((r) => r >= root / far && r <= root * far && (r === root || Math.abs(r / root - 1) > 1e-9 /* the price itself, but for the rounding: there is no way between the two to measure on */));
  const ids = new Map<string, number>(), owner = who.map((o) => { if (o === undefined) return -1; if (o === null || NOBODY.has(o)) return -2; if (!ids.has(o)) ids.set(o, ids.size); return ids.get(o)!; });
  const has = new Float64Array(ids.size), fresh = () => ({ whole: Infinity, no1: Infinity, no3: Infinity, all1: Infinity, all3: Infinity }), near = fresh(), count = fresh();
  /** one bound of the count: `of` = each position's part of it; all in the second mint, at the price of now */
  const bound = (of: (p: Pick<Position, "l" | "low" | "high">, i: number) => number, into: ReturnType<typeof fresh>[], vault?: number) => {
    let sum = unseen * root, not = sum; has.fill(0);
    ps.forEach((p, i) => { const part = of(p, i); if (!part) return; sum += part; const o = owner[i]!; if (o === -1) not += part; else if (o >= 0) has[o]! += part; });
    let x = 0, y = 0, z = 0; for (const h of has) if (h > x) { z = y; y = x; x = h; } else if (h > y) { z = y; y = h; } else if (h > z) z = h;
    const k = vault !== undefined && sum > 0 ? vault / sum : 1, put = (least: ReturnType<typeof fresh>, what: keyof typeof least, n: number) => { least[what] = Math.min(least[what], (what === "whole" ? k : Math.min(1, k)) * n); };
    for (const least of into) { put(least, "whole", sum); put(least, "all1", sum - x); put(least, "all3", sum - x - y - z); put(least, "no1", sum - x - not); put(least, "no3", sum - x - y - z - not); }
  };
  for (const r of points) {
    const down = r < root, width = down ? root - r : 1 / root - 1 / r;
    bound((p, i) => root * (r === root ? (p.low <= now && now < p.high ? p.l : 0) : (p.l * Math.max(0, down ? Math.min(b[i]!, root) - Math.max(a[i]!, r) : 1 / Math.max(a[i]!, root) - 1 / Math.min(b[i]!, r))) / width), [near, count]);
  }
  bound((p, i) => p.l * Math.max(0, Math.min(b[i]!, root) - a[i]!), [count], vaults?.[1]);
  bound((p, i) => root * root * p.l * Math.max(0, 1 / Math.max(a[i]!, root) - 1 / b[i]!), [count], vaults && root * root * vaults[0]);
  if (!(near.whole > 0)) return { one: 0, three: 0 };
  return answer((n, all) => (all ? (n === 1 ? near.all1 : near.all3) : n === 1 ? near.no1 : near.no3) / near.whole, unseen > 0 || owner.includes(-1), (all) => (count.whole > 0 ? (all ? count.all1 : count.no1) / count.whole : 0));
}
/** a concentrated pool: only what lies near the price counts. What lies elsewhere helps nobody, but it is in the vaults with the rest, so whose that is is asked too, the largest first */
async function ofPositions(ask: Ask, dex: "wp" | "rl", pool: string, first: Account, vaults?: Sides): Promise<Stays> {
  const L = POSITION[dex], from = Math.min(L.nft, L.pool), to = Math.max(L.high + 4, L.liquidity + 16);
  const read = async (a: Account) => {
    const now = a.data.readInt32LE(L.tick), every = (await ofProgram(ask, a.owner, [{ dataSize: L.size }, same(L.pool, pool)], from, to - from)).map(({ key, data: d }): Position => {
      const p = { key, nft: pk(d, L.nft - from), l: Number(u128(d, L.liquidity - from)), low: d.readInt32LE(L.low - from), high: d.readInt32LE(L.high - from) }, root = (t: number) => 1.0001 ** ((Math.min(now + BAND_TICKS, Math.max(now - BAND_TICKS, t)) - now) / 2), [x, y] = [root(p.low), root(p.high)];
      const above = (x: number, y: number) => p.l * (y > 1 ? 1 / Math.max(x, 1) - 1 / y : 0), below = (x: number, y: number) => p.l * (x < 1 ? Math.min(y, 1) - x : 0), [from_, to_] = [p.low, p.high].map((t) => 1.0001 ** ((t - now) / 2)) as [number, number];
      return { ...p, worth: [above(x, y) + below(x, y), below(from_, to_), above(from_, to_)] };
    }).filter((p) => p.l > 0 && p.worth.some((x) => x > 0)), all = [0, 1, 2].map((i) => every.reduce((s, p) => s + p.worth[i]!, 0)), part = (p: Position) => Math.max(...p.worth.map((x, i) => (all[i]! > 0 ? x / all[i]! : 0)));
    // the largest first, whichever of the three it is large in
    every.sort((x, y) => part(y) - part(x)); const near = every.filter((p) => p.worth[0] > 0);
    const states = Number(u128(a.data, L.states)), missing = states - near.reduce((s, p) => (p.low <= now && now < p.high ? s + p.l : s), 0);
    return { a, now, near, every, all, missing: missing > TWO_READS * states ? missing : 0, none: missing > HALF * states };
  };
  let got = await read(first);
  // a position that was opened or closed between the two reads: once more, and what is missing then belongs to somebody whom we do not see
  if (got.missing) { const [again] = await accountsOf(ask, [pool]); if (!again) throw new UpstreamError("mainnet RPC: a pool that cannot be read"); if (!near2(u128(first.data, L.states), u128(again.data, L.states))) throw new Moved(); got = await read(again); }
  if (got.none) throw new UpstreamError("mainnet RPC: a pool without its positions");
  const { a, now, near, every, all, missing } = got; if (!near.length) return { one: 0, three: 0 };
  // Orca: a position locked for good has an account that says so (its pool at 72, the position at 8)
  const locked = dex === "wp" ? new Set((await ofProgram(ask, a.owner, [{ dataSize: 241 }, same(72, pool)], 8, 32)).map((x) => pk(x.data, 0))) : new Set<string>();
  // of those far from the price nobody is asked for the smallest. They stay in the count as not found out, like everybody whose holder is not found: they may be the largest owner's
  const far = every.filter((p) => !(p.worth[0] > 0)), left = [1, 2].map((i) => far.reduce((s, p) => s + p.worth[i]!, 0)); let n = 0; while (n < Math.min(far.length, LOOKED_AT) && left.some((x, i) => x > TOO_SMALL * all[i + 1]!)) { [1, 2].forEach((i) => { left[i - 1]! -= far[n]!.worth[i]!; }); n++; }
  const skip = new Set(far.slice(n)), who = await holders(ask, every.filter((p) => !locked.has(p.key) && !skip.has(p)));
  return staysNear(Number(u128(a.data, L.root)) / 2 ** 64, now, every, every.map((p) => (locked.has(p.key) ? null : skip.has(p) ? undefined : who.get(p.nft))), missing, vaults);
}

const askOf = (f: Fetch): Ask => (method, params) => mainnetRpc(method, params, f, BYTES, WAIT_MS);
/** a look at a pool that moves is made so many times at most */
const LOOKS = 3;
/**
 * The pool as it is now, by its own accounts, all of them in one answer, so that they are of one moment. Which they are the pool says: `keys` are those of the last time, and when they are not (or no more) the
 * right ones, the same is asked again with those that it names now. A concentrated pool: its price, and how
 * much lies near it (depth.ts). In every other kind an owner has a share of everything that is in it, the same at any price: there only the number of shares can make an answer old
 */
interface Sight { a: Account; dex: DexCode; keys: string[]; price: number; depth: number; /** a concentrated pool's: money far from the price comes and goes, and the depth says nothing of it */ vaults?: Sides; holds: Look["holds"] }
async function sightOf(ask: Ask, pool: string, keys?: string[]): Promise<Sight> {
  const readable = (a: Account | null | undefined): DexCode | undefined => { const dex = a ? POOL_PROGRAMS[a.owner]?.dex : undefined; return dex === "md" ? undefined : dex; }, bad = (what: string) => new UpstreamError(`mainnet RPC: ${what} that cannot be read`);
  const rest = (a: Account, dex: DexCode): string[] => [...VAULTS[dex]!.map((o) => pk(a.data, o)), ...(dex === "wp" || dex === "rl" ? tickArrayKeys(dex, pool, a, u128(a.data, POSITION[dex].root)) : [])];
  if (!keys) { const [first] = await accountsOf(ask, [pool]), was = readable(first); if (!first || !was) throw bad("a pool"); keys = rest(first, was); }
  for (let i = 1; ; i++) {
    const [a, x, y, ...arrays] = await accountsOf(ask, [pool, ...keys], TICK_SLICE), dex = readable(a); if (!a || !dex) throw bad("a pool");
    const now = rest(a, dex); if (now.join() !== keys.join()) { if (i === LOOKS) throw new Moved(); keys = now; continue; } // the price has gone on to other tick arrays
    if (![x, y].every((v) => v && v.data.length >= 72)) throw bad("a pool's vault");
    const ticks = arrays.map((t) => readTicks(t ?? null, a.owner, dex === "wp" ? a.data.readUInt16LE(41) : 0)); if (ticks.includes(null)) throw bad("a tick array");
    const at = atPrice(a), near = at && depthLiquidity(dex as "wp" | "rl" | "m2", a, at.root, at.liquidity, (ticks as Tick[][]).flat());
    const vaults = [x!, y!].map((v, n) => Math.max(0, Number(readU64LE(v.data, 64)) - (ASIDE[dex] ?? []).reduce((s, o) => s + Number(readU64LE(a.data, o + 8 * n)), 0))) as unknown as Sides, holds = holdsOf(a, dex, vaults, near);
    if (dex === "wp" || dex === "rl") return { a, dex, keys, holds, vaults, price: (Number(at!.root) / 2 ** 64) ** 2, depth: Number(near) };
    return { a, dex, keys, holds, price: 1, depth: dex === "m2" ? Number(u128(a.data, 360)) : Number(readU64LE(a.data, LP[dex]![1])) };
  }
}
/** Meteora DAMM v2 keeps the fees that nobody has fetched yet in the same vaults, and they can be nearly as much as the pool has: what is the pool's follows from its liquidity and the two ends of its range */
const ofRange = (d: Uint8Array): [number, number] => { const l = Number(u128(d, 360)) / 2 ** 64, [low, high, now] = [424, 440, 456].map((o) => Number(u128(d, o)) / 2 ** 64) as [number, number, number]; return now > 0 && high > 0 ? [Math.max(0, l * (1 / now - 1 / high)), Math.max(0, l * (now - low))] : [0, 0]; };
/** what is in a pool's two vaults, in the order of its two mints */
type Sides = readonly [number, number];
/** what lies in the pool near its price, as collect.ts counts it, but from its own two vaults. In an ordinary pool both sides are worth the same at its price. In the others: what the liquidity near the price stands for, and no more than there is */
function holdsOf(a: Account, dex: DexCode, has: Sides, near: bigint | null): Look["holds"] {
  const range = dex === "m2" ? ofRange(a.data) : has, vaults = has.map((n, i) => Math.min(n, range[i]!));
  const at = POOL_PROGRAMS[a.owner]!.mints.map((o) => pk(a.data, o)), quote = (Object.keys(QUOTES) as QuoteCode[]).find((q) => at.includes(QUOTES[q].mint)); if (!quote) return null;
  const first = at[0] === QUOTES[quote].mint, one = 10 ** QUOTES[quote].decimals, mine = vaults[first ? 0 : 1]! / one; if (near === null) return { quoteSide: mine, tokenSide: mine };
  const side = quoteAtPrice(a, quote, near)!, price = (Number(atPrice(a)!.root) / 2 ** 64) ** 2, other = vaults[first ? 1 : 0]! * (first ? (price > 0 ? 1 / price : 0) : price) / one;
  return { quoteSide: Math.min(side, mine), tokenSide: Math.min(side, other) };
}
export const readStays = async (pool: string, f: Fetch = fetch): Promise<Look> => { const ask = askOf(f), s = await sightOf(ask, pool); return { ...(await staysAt(ask, pool, s)), holds: s.holds }; };
async function staysAt(ask: Ask, pool: string, { a, dex, vaults }: Sight): Promise<Stays> {
  // so many positions that their list is too long for us: nobody is counted
  return (dex === "wp" || dex === "rl" ? ofPositions(ask, dex, pool, a, vaults) : dex === "m2" ? ofDamm(ask, pool, a) : ofShares(ask, dex, a.data)).catch((e: unknown) => { if (tooLarge(e)) return { one: 0, three: 0, seen: { one: 1, three: 1 } }; throw e; });
}

/**
 * A look counts only when the pool reads the same after the last of its questions as before the first: the same price and depth (LP tokens, liquidity), and in a concentrated one the same in both vaults, within the bounds that a kept answer has. Else it
 * is no look, and there is another one from where the pool stands now (`again`), a few times; then nothing is said. So whoever began it gets the answer of the last one, whole: its owners and its money
 */
async function stillPool(ask: Ask, pool: string, sight: Sight, again: (s: Sight) => void): Promise<Look> {
  for (let i = 1; ; i++) {
    // what went wrong can be the move itself: LP tokens that nobody holds any more
    const got = await staysAt(ask, pool, sight).catch((e: unknown) => ({ failed: e })), after = await sightOf(ask, pool, sight.keys), stood = same2(sight, after) && sameSides(sight, after) && !("failed" in got && got.failed instanceof Moved);
    if (stood && !("failed" in got)) return { ...got, holds: sight.holds };
    if (i === LOOKS || stood) throw "failed" in got ? got.failed : new Moved();
    sight = after; again(after);
  }
}

/** what is known of a pool: the last answer, with the pool as it was at that look (as it says itself, and as the asker saw it); and a look that is out now */
interface At { price: number; depth: number; vaults?: Sides; mark?: Mark }
interface Known { last?: At & { at: number; stays: Stays }; going?: At & { at: number; look: Promise<Look> }; failedAt?: number; /** the accounts that belong to the pool, when it was read last */ keys?: string[] }
const known = new Map<string, Known>();
export const resetOwners = (): void => known.clear();
/** THE record of a pool: made once and then changed in place, never copied. A look that is out writes into it when it comes back, however many asked or failed meanwhile */
const recordOf = (pool: string): Known => { const k = known.get(pool) ?? {}; known.delete(pool); known.set(pool, k); if (known.size > KEPT) known.delete(known.keys().next().value!); return k; };
const near = (a: number, b: number, part: number): boolean => Math.abs(a - b) <= part * Math.min(a, b);
const same2 = (a: Mark, b: Mark): boolean => near(a.price, b.price, PRICE_NEAR) && near(a.depth, b.depth, DEPTH_NEAR);
/** in both vaults of a concentrated pool about as much as then */
const sameSides = (a: At, b: At): boolean => (a.vaults ?? []).every((x, i) => near(x, b.vaults?.[i] ?? 0, DEPTH_NEAR));
/**
 * THE RULE: an answer is only ever used for the pool as it was when it was given. By the pool's own word, and by the asker's own prices too where he has some: one that was given without those is none for him.
 * Who has prices asks for dollars as well, and those hang on what lies in the vaults; the watch has none and asks for the owners' parts of the liquidity only
 */
const speaksFor = (then: At, now: At): boolean => same2(then, now) && (!now.mark || (!!then.mark && same2(then.mark, now.mark) && sameSides(then, now)));
/** for a list of tokens, without asking anybody: what is known of a pool's owners and was given at this price and depth; undefined = nothing */
export const knownStays = (pool: string, now = Date.now(), mark?: Mark): Stays | undefined => { const k = known.get(pool)?.last; return k && mark && k.mark && now - k.at < OWNERS_MS && same2(k.mark, mark) ? k.stays : undefined; };
/**
 * A pool's owners. The pool itself is read each time, before anything that is known is used: is it still at the price and the depth of the last answer, that holds; or of a look that is out now, all who ask
 * share it (one that began no longer ago than SHARED_MS); else there is a new look. That goes on when nobody waits any more, and its answer is kept unless a look that began later has answered already.
 * A look that fails is no answer, and no older one takes its place. What lies in the pool is of now with a kept answer (it was just read, and the owners' parts still hold for it), else of the look.
 * `most`: as old may a kept answer be (0: a new look, whatever is known). `mark`: the pool as the asker sees it now
 */
export async function checkOwners(pool: string, f: Fetch = fetch, now = Date.now(), most = OWNERS_MS, mark?: Mark): Promise<Look> {
  const ask = askOf(f), k = recordOf(pool), rests = (): boolean => !k.going && k.failedAt !== undefined && now - k.failedAt < REST_MS, rest = () => new UpstreamError("mainnet RPC: the owners could not be read a moment ago");
  if (rests() && !k.last) throw rest();
  const sight = await sightOf(ask, pool, k.keys).catch((e: unknown) => { k.failedAt = now; throw e; }), here = { price: sight.price, depth: sight.depth, vaults: sight.vaults, mark, at: now }; k.keys = sight.keys;
  if (k.last && now - k.last.at < most && speaksFor(k.last, here)) return { ...k.last.stays, holds: sight.holds };
  const out = k.going;
  // a look that was made again meanwhile speaks for another pool than the one he asked about
  if (out && now - out.at < SHARED_MS && speaksFor(out, here)) return out.look.then((seen) => (speaksFor(out, here) ? seen : checkOwners(pool, f, now, most, mark)));
  if (rests()) throw rest();
  // the answer, the price and depth it is for and the moment it began are one thing: they come from the look itself, and are written down together
  const over = (): boolean => { const last = k.going === mine; if (last) k.going = undefined; return last; }, mine: NonNullable<Known["going"]> = { ...here, look: stillPool(ask, pool, sight, (s) => { Object.assign(mine, { price: s.price, depth: s.depth, vaults: s.vaults, mark: undefined }); }).then(
    (seen) => { over(); if (!k.last || k.last.at <= now) { const { holds: _, ...stays } = seen; k.last = { price: mine.price, depth: mine.depth, vaults: mine.vaults, mark: mine.mark, at: now, stays }; k.failedAt = undefined; } return seen; },
    (e: unknown) => { if (over()) k.failedAt = now; throw e; },
  ) };
  k.going = mine; return mine.look;
}
