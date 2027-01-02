/**
 * A person's money, wherever it lies in this dex: in seats, in the liquidity of pools they own, in loss buffers. The ONE place that looks for it. What cannot be read is counted and said, never
 * left out as if it were nothing. Anybody can make a dex with a token of their own on the same programs and name somebody else as the owner of what is in it: nothing outside of ours is looked at.
 */
import type { PublicKey } from "@solana/web3.js";
import { STATUS, companions, discoverReceipts, parseInsPool, parseMarket, readStake, type Market, type StakeView } from "@percolator/lean";
import type { EnginePosition } from "../types";
import type { AddonsContext } from "./context";
import { scanning } from "../scan";
import { freeOf } from "./seat/free";
import { gainStuck } from "./held";
import { locksOf, type Free, type Held } from "./launcher/lock";
import { endSlots, standOf, waysOut } from "./seat/way-out";
import { readLimitsInput } from "./views/rc";
import { asTheyPayNow, type Stake } from "./stake-now";

const { poolOrders: PO } = companions;
type Unread = () => void;
const many = async (ctx: AddonsContext, keys: readonly PublicKey[]) => {
  const out = []; for (let i = 0; i < keys.length; i += 100) out.push(...(await ctx.conn.getMultipleAccountsInfo(keys.slice(i, i + 100), "confirmed"))); return out;
};
const ours = (ctx: AddonsContext, dex: PublicKey): boolean => dex.equals(ctx.lean.deployment.dex);

export type Left = companions.poolOrders.FoundSeat & { worth: bigint; position?: Pick<EnginePosition, "side" | "notional" | "closeSize">; /** its signed size */ held?: bigint; /** what a withdrawal pays out of it now; null = not known */ free?: bigint | null; /** when it was read */ slot: bigint } & ReturnType<typeof waysOut>;
/** the seats of pools that no market on the page trades with (`shown`: their risk configs), with the steps that get the money out. One that cannot be read is left out and counted */
export async function readLeft(ctx: AddonsContext, wallet: PublicKey, shown: ReadonlySet<string>, /** the page's list came back short: a market that is not on it may still be one that others trade in */ short = false): Promise<{ left: Left[]; unread: number }> {
  let unread = 0;
  const found = (await PO.findSeats(scanning(ctx.conn), ctx.dep.risk!.program, wallet, () => { unread++; })).filter((s) => ours(ctx, s.pool.dex) && !shown.has(s.rcfg.toBase58()));
  const left = await Promise.all(found.map(async (f) => {
    try {
      // the scan that found it can be 15 s old (the app's RPC keeps the answer); what it says of a close must be from now
      const fresh = await PO.readSeat(ctx.conn, f.pool, wallet); if (!fresh) return [];
      const s = { ...f, ...fresh };
      const { lean } = ctx, [r, now] = await Promise.all([lean.client.snapshot([s.portfolio]), s.asked ? ctx.conn.getSlot("confirmed") : 0]);
      const portfolio = r.portfolio(s.portfolio); if (!portfolio.owner.equals(s.address)) return [];
      const a = lean.accountOf(s.portfolio, portfolio, r.markets, r.slot), position = a.positions[0], slot = BigInt(now) > r.slot ? BigInt(now) : r.slot;
      const market = r.markets.get(s.pool.market.toBase58()), ways = waysOut(standOf({ seat: s, portfolio, markets: r.markets, market, slot, listed: short, position, stuck: !position && await gainStuck(ctx, s.pool, s.portfolio, portfolio, r.markets, slot) }));
      // as the withdrawal works it out (plans.ts planLeave): beside a position the pool's rules say how much has to stay
      const out = ways.steps.includes("take") || ways.steps.includes("part"), rules = out && position ? await readLimitsInput(ctx, s.rcfg, s.portfolio).then((x) => x.input, () => null) : null;
      const free = !out ? 0n : market ? freeOf(a, rules, { portfolio, key: s.pool.market, market, slot: r.slot }) : position ? null : a.capital;
      return [{ ...s, slot, worth: a.equity, position, held: !position ? 0n : position.side === "long" ? position.size : -position.size, free, ...ways }];
    } catch { unread++; return []; }
  }));
  return { left: left.flat(), unread };
}

/**
 * a part of a loss buffer. `lock`: the wallet's opening stake, which the program holds (launcher/lock.ts Free). `end`: the date of the notice that was given for its pool, chain time; null = none.
 * `amount`: what went in. `ends`: what stands between it and the end of the market, where nobody else may ever do it (seat/plans.ts planStakeEnd)
 * `unopened`: the stake is in the lock of a market that was never opened; `endsIn`: slots until its creator may end it, while nobody is in it and it gets no price; `priced`: it got a price after the stake went in; `unchecked`: its vault's account could not be asked for, so it may have been opened
 */
export type HeldStake = Stake & { lock?: Free & { amount: bigint; ends?: StakeEnd }; unopened?: { endsIn?: bigint; priced?: true; unchecked?: true }; /** what the wallet's lock in this market was given, for a stake that is not in it */ beside?: bigint };
export type StakeEnd = "end" | "settle";
/** nobody has a position in this market or waits for a gain from one */
export const nobodyIn = (m: Market): boolean => !m.activeLegs && !m.oiLong && !m.oiShort && !m.rawBasisLong && !m.rawBasisShort && m.realizedPool >= m.totalPosPnl;
/** how old its price must be before who has a stake locked in a market may end it. A whole day. In a market that was never opened and that nobody is in, that day would protect nobody: there the market's own limit is enough, as the program asks of anybody */
export const endAfter = (m: Market, unopened: boolean): bigint => ((unopened && nobodyIn(m)) || m.maxStaleness > endSlots() ? m.maxStaleness : endSlots());
/** A market whose price is that old may be ended by who has a stake locked in it; one that winds down with nobody in it may be settled. The keeper settles the markets it serves, and starts no end */
export const stakeEnd = (m: Market, slot: bigint, unopened = false): StakeEnd | undefined => (m.status === STATUS.ACTIVE ? (slot - m.lastOracleSlot > endAfter(m, unopened) ? "end" : undefined) : m.status === STATUS.WINDDOWN && nobodyIn(m) ? "settle" : undefined);
/** the loss buffers `owner` has a part of, its opening stakes in their locks included. One that losses have used up is worth nothing and still has the rent of its receipt in it */
export async function readBuffers(ctx: AddonsContext, owner: PublicKey, unread: Unread = () => {}): Promise<HeldStake[]> {
  const { insuranceModule, percolator: core } = ctx.lean.deployment.programs, conn = scanning(ctx.conn), keys = { core, dex: ctx.lean.deployment.dex, insuranceModule };
  const [rows, locks] = await Promise.all([discoverReceipts(conn, insuranceModule, { owner }), locksOf({ ...ctx, conn }, owner).catch(() => { unread(); return []; })]);
  const pools = await many(ctx, rows.map((r) => r.data.pool)), at = rows.flatMap((r, i) => {
    try { const p = parseInsPool(Buffer.from(pools[i]!.data)); return p.poolKind === 1 && p.percolator.equals(core) && ours(ctx, p.dex) ? [r.address] : []; } catch { if (r.data.shares > 0n) unread(); return []; }
  });
  const read = async (key: PublicKey, held?: Held): Promise<HeldStake[]> => {
    try {
      const { stake } = await readStake(conn, keys, key); if (!held) return [stake];
      const m = held.market, ends = m && held.free.at !== "free" ? stakeEnd(m, stake.pool.slot, held.sure) : undefined;
      // said before it is due: only of a market that the shorter wait is for
      const endsIn = held.sure && !ends && m?.status === STATUS.ACTIVE && nobodyIn(m) ? m.lastOracleSlot + endAfter(m, true) + 1n - stake.pool.slot : undefined;
      return [{ ...stake, lock: { ...held.free, amount: held.lock.amount, ...(ends ? { ends } : {}) }, ...(held.unopened ? { unopened: { ...(endsIn === undefined ? {} : { endsIn }), ...(held.priced ? { priced: true as const } : {}), ...(held.sure ? {} : { unchecked: true as const }) } } : {}) }];
    } catch (e) { if (!/account not found/.test(String((e as Error)?.message))) unread(); return []; }
  };
  const out = await Promise.all([...at.map((key) => read(key)), ...locks.map((l) => read(l.lock.receipt, l))]);
  const inLock = new Map(locks.map((l) => [l.lock.market.toBase58(), l.lock.amount]));
  const now = await asTheyPayNow(ctx, out.flat().filter((s) => s.receipt.shares > 0n), unread);
  // a lock that is free and used up has nothing to come back for. That is asked of the stake as the program pays it: fees that wait can still fill it, and one that could not be read (`unsure`) stays and says so
  return now.filter((s) => !(s.lock?.at === "free" && s.worth === 0n && !s.unsure)).map((s) => { const beside = s.lock ? undefined : inLock.get(s.pool.market.toBase58()); return beside === undefined ? s : { ...s, beside }; });
}
