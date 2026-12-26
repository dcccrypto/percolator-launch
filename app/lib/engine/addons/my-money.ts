/**
 * A person's money, wherever it lies in this dex: in seats, in the liquidity of pools they own, in loss buffers. The ONE place that looks for it. What cannot be read is counted and said, never
 * left out as if it were nothing. Anybody can make a dex with a token of their own on the same programs and name somebody else as the owner of what is in it: nothing outside of ours is looked at.
 */
import type { PublicKey } from "@solana/web3.js";
import { companions, discoverReceipts, parseInsPool, parsePortfolio, readStake, type StakeView } from "@percolator/lean";
import type { EnginePosition } from "../types";
import type { AddonsContext } from "./context";
import { scanAccounts, scanning } from "../scan";
import { freeOf } from "./seat/free";
import { onPyth } from "./seat/plans";
import { gainStuck } from "./held";
import { standOf, waysOut } from "./seat/way-out";
import { readLimitsInput } from "./views/rc";

const { poolOrders: PO, riskController: RC } = companions;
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
      const { lean } = ctx, [r, pyth, now] = await Promise.all([lean.client.snapshot([s.portfolio]), s.asked && onPyth(ctx, s.pool.market), s.asked ? ctx.conn.getSlot("confirmed") : 0]);
      const portfolio = r.portfolio(s.portfolio); if (!portfolio.owner.equals(s.address)) return [];
      const a = lean.accountOf(s.portfolio, portfolio, r.markets, r.slot), position = a.positions[0], slot = BigInt(now) > r.slot ? BigInt(now) : r.slot;
      const market = r.markets.get(s.pool.market.toBase58()), ways = waysOut(standOf({ seat: s, portfolio, markets: r.markets, market, slot, pyth, listed: short, position, stuck: !position && await gainStuck(ctx, s.pool, s.portfolio, portfolio, r.markets, slot) }));
      // as the withdrawal works it out (plans.ts planLeave): beside a position the pool's rules say how much has to stay
      const out = ways.steps.includes("take") || ways.steps.includes("part"), rules = out && position ? await readLimitsInput(ctx, s.rcfg, s.portfolio).then((x) => x.input, () => null) : null;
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
    try { const p = parseInsPool(Buffer.from(pools[i]!.data)); return p.poolKind === 1 && p.percolator.equals(core) && ours(ctx, p.dex) ? [r.address] : []; } catch { if (r.data.shares > 0n) unread(); return []; }
  });
  const out = await Promise.all(at.map(async (key) => { try { return [(await readStake(conn, { core, dex: ctx.lean.deployment.dex, insuranceModule }, key)).stake]; } catch (e) { if (!/account not found/.test(String((e as Error)?.message))) unread(); return []; } }));
  return out.flat().filter((s) => s.receipt.shares > 0n);
}
