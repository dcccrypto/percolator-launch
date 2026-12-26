/**
 * A person's money, wherever it lies: in seats, in the liquidity of pools they own, in loss buffers. The ONE place that looks for it: in every dex that was ever made with our programs, since
 * the markets move to a new dex now and then and money stays where it was put. What cannot be read is counted and said, never left out as if it were nothing.
 * What is found is taken out through the dex it lies in (in-dex.ts).
 */
import type { PublicKey } from "@solana/web3.js";
import { companions, discoverReceipts, parseDex, parseInsPool, parsePortfolio, readStake, type StakeView } from "@percolator/lean";
import type { EnginePosition } from "../types";
import type { AddonsContext } from "./context";
import { inDexOf } from "./in-dex";
import { scanAccounts, scanning } from "../scan";
import { freeOf } from "./seat/free";
import { onPyth } from "./seat/plans";
import { gainStuck } from "./seat/losers";
import { standOf, waysOut } from "./seat/way-out";
import { readLimitsInput } from "./views/rc";

const { poolOrders: PO, riskController: RC } = companions;
type Unread = () => void;
const many = async (ctx: AddonsContext, keys: readonly PublicKey[]) => {
  const out = []; for (let i = 0; i < keys.length; i += 100) out.push(...(await ctx.conn.getMultipleAccountsInfo(keys.slice(i, i + 100), "confirmed"))); return out;
};
/**
 * Which of these dexes hold our quote token? Anybody can make a dex with a token of their own on the same programs, and name somebody else as the owner of what is in it: that is not money. One
 * whose account does not say (gone, not to be read as a dex) counts as ours: it is then shown, and the withdrawal says what is wrong with it.
 */
export async function inOurMoney(ctx: AddonsContext, dexes: readonly PublicKey[]): Promise<(dex: PublicKey) => boolean> {
  const now = ctx.lean.deployment, others = [...new Map(dexes.filter((d) => !d.equals(now.dex)).map((d) => [d.toBase58(), d])).values()], alien = new Set<string>();
  (await many(ctx, others)).forEach((a, i) => { try { if (a && !parseDex(Buffer.from(a.data)).quoteMint.equals(now.quoteMint)) alien.add(others[i]!.toBase58()); } catch { /* not known */ } });
  return (d) => !alien.has(d.toBase58());
}

export type Left = companions.poolOrders.FoundSeat & { worth: bigint; position?: Pick<EnginePosition, "side" | "notional" | "closeSize">; /** its signed size */ held?: bigint; /** what a withdrawal pays out of it now; null = not known */ free?: bigint | null; /** when it was read */ slot: bigint } & ReturnType<typeof waysOut>;
/** the seats of pools that no market on the page trades with (`shown`: their risk configs), with the steps that get the money out. One that cannot be read is left out and counted */
export async function readLeft(ctx: AddonsContext, wallet: PublicKey, shown: ReadonlySet<string>, /** the page's list came back short: a market that is not on it may still be one that others trade in */ short = false): Promise<{ left: Left[]; unread: number }> {
  let unread = 0;
  const found = (await PO.findSeats(scanning(ctx.conn), ctx.dep.risk!.program, wallet, () => { unread++; })).filter((s) => !shown.has(s.rcfg.toBase58()));
  const left = await Promise.all(found.map(async (f) => {
    try {
      // the scan that found it can be 15 s old (the app's RPC keeps the answer); what it says of a close must be from now
      const fresh = await PO.readSeat(ctx.conn, f.pool, wallet); if (!fresh) return [];
      const s = { ...f, ...fresh };
      const there = inDexOf(ctx, s.pool.dex), { lean } = there, [r, pyth, now] = await Promise.all([lean.client.snapshot([s.portfolio]), s.asked && onPyth(ctx, s.pool.market), s.asked ? ctx.conn.getSlot("confirmed") : 0]);
      const portfolio = r.portfolio(s.portfolio); if (!portfolio.owner.equals(s.address)) return [];
      const a = lean.accountOf(s.portfolio, portfolio, r.markets, r.slot), position = a.positions[0], slot = BigInt(now) > r.slot ? BigInt(now) : r.slot;
      const market = r.markets.get(s.pool.market.toBase58()), ways = waysOut(standOf({ seat: s, portfolio, markets: r.markets, market, slot, pyth, listed: short, position, stuck: !position && await gainStuck(there, s.pool, s.portfolio, portfolio, r.markets, slot) }));
      // as the withdrawal works it out (plans.ts planLeave): beside a position the pool's rules say how much has to stay
      const out = ways.steps.includes("take") || ways.steps.includes("part"), rules = out && position ? await readLimitsInput(there, s.rcfg, s.portfolio).then((x) => x.input, () => null) : null;
      const free = !out ? 0n : market ? freeOf(a, rules, { portfolio, key: s.pool.market, market, slot: r.slot }) : position ? null : a.capital;
      return [{ ...s, slot, worth: a.equity, position, held: !position ? 0n : position.side === "long" ? position.size : -position.size, free, ...ways }];
    } catch { unread++; return []; }
  }));
  return { left: left.flat(), unread };
}

/** the loss buffers `owner` has a part of. One that losses have used up is worth nothing and still has the rent of its receipt in it */
export async function readBuffers(ctx: AddonsContext, owner: PublicKey, unread: Unread = () => {}): Promise<StakeView[]> {
  const { insuranceModule, percolator: core } = ctx.lean.deployment.programs, conn = scanning(ctx.conn), rows = await discoverReceipts(conn, insuranceModule, { owner });
  const pools = await many(ctx, rows.map((r) => r.data.pool)), at = rows.flatMap((r, i) => {
    try { const p = parseInsPool(Buffer.from(pools[i]!.data)); return p.poolKind === 1 && p.percolator.equals(core) ? [{ address: r.address, dex: p.dex }] : []; } catch { if (r.data.shares > 0n) unread(); return []; }
  });
  const ours = await inOurMoney(ctx, at.map((x) => x.dex));
  const out = await Promise.all(at.filter((x) => ours(x.dex)).map(async (x) => { try { return [(await readStake(conn, { core, dex: x.dex, insuranceModule }, x.address)).stake]; } catch (e) { if (!/account not found/.test(String((e as Error)?.message))) unread(); return []; } }));
  return out.flat().filter((s) => s.receipt.shares > 0n);
}

/** a pool whose liquidity belongs to `owner` */
export interface OwnPool { cfg: PublicKey; market: PublicKey; dex: PublicKey; lpAuth: PublicKey; capital: bigint; /** what its open positions hold on top of the capital */ locked?: bigint; /** nothing is in it any more */ empty: boolean }
/** offset of the liquidity's owner in a risk config (SDK companions/risk.ts parseRiskCfg) */
const LP_AUTH = 168;
type Cfgs = readonly { address: PublicKey; data: Uint8Array | null }[];
/** `cfgs`: the program's risk configs, when they were just read */
export async function readPools(ctx: AddonsContext, owner: PublicKey, unread: Unread = () => {}, cfgs?: Cfgs): Promise<OwnPool[]> {
  const risk = ctx.dep.risk; if (!risk) return [];
  const all: Cfgs = cfgs ?? (await scanAccounts(ctx.conn, risk.program, [{ dataSize: RC.RC_CFG_SIZE }, { memcmp: { offset: LP_AUTH, bytes: owner.toBase58() } }])).map((r) => ({ address: r.pubkey, data: r.account.data }));
  const rows = all.filter((r) => r.data?.length === RC.RC_CFG_SIZE && owner.toBuffer().equals(Buffer.from(r.data.subarray(LP_AUTH, LP_AUTH + 32)))).flatMap((r) => {
    try { const c = RC.parseRiskCfg(Buffer.from(r.data!)); return c.percolator.equals(ctx.lean.deployment.programs.percolator) && c.lpAuth.equals(owner) ? [{ cfg: r.address, c }] : []; } catch { unread(); return []; }
  });
  const ours = await inOurMoney(ctx, rows.map((r) => r.c.dex)), mine = rows.filter((r) => ours(r.c.dex)), books = await many(ctx, mine.map((r) => r.c.lpPortfolio));
  return mine.flatMap(({ cfg, c }, i) => {
    try { const a = books[i], p = a ? parsePortfolio(Buffer.from(a.data)) : null; return [{ cfg, market: c.market, dex: c.dex, lpAuth: c.lpAuth, capital: p?.capital ?? 0n, locked: p?.totalLockedMm ?? 0n, empty: !p || (p.capital === 0n && !p.legs.length) }]; } catch { unread(); return []; }
  });
}
/** the pools that lie in another dex than the page's */
export const poolsElsewhere = async (ctx: AddonsContext, owner: PublicKey, unread?: Unread, cfgs?: Cfgs): Promise<OwnPool[]> => (await readPools(ctx, owner, unread, cfgs)).filter((p) => !p.dex.equals(ctx.lean.deployment.dex));

/** all of it that the page's own lists do not show. `sum`: what it is worth; `unread`: how much of it could not be read, a whole kind counted as one */
export async function readElsewhere(ctx: AddonsContext, wallet: PublicKey, shown: ReadonlySet<string>): Promise<{ sum: bigint; unread: number }> {
  let sum = 0n, unread = 0; const miss = () => { unread++; }, now = ctx.lean.deployment.dex, add = (v: bigint) => { if (v > 0n) sum += v; };
  await Promise.all([
    readLeft(ctx, wallet, shown).then((r) => { r.left.forEach((s) => add(s.worth)); unread += r.unread; }),
    readBuffers(ctx, wallet, miss).then((r) => r.forEach((s) => { if (!s.pool.pool.dex.equals(now)) add(s.worth); })),
    poolsElsewhere(ctx, wallet, miss).then((r) => r.forEach((p) => add(p.capital + (p.locked ?? 0n)))), // as the portfolio counts it: what open positions hold is still the wallet's
  ].map((x) => x.catch(miss)));
  return { sum, unread };
}
