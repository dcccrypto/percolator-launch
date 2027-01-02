/**
 * The Stake page. People read "insurance fund" for the loss buffer of a market (the program's and the code's word), and "vault" for the liquidity that traders trade against.
 * The words that tell them apart are written here once, and what the page shows of every fund. Display only: nothing here goes into a transaction or a check.
 */
import type { PublicKey } from "@solana/web3.js";
import { STATUS, companions, parseInsPool, parseMarket } from "@percolator/lean";
import type { AddonsContext } from "../context";
import { isOurs, launcherRecordRows, ourCfgs, recordOfNow } from "../launcher/reads";
import { isOurBufferPool } from "../launcher/split";

const { launcher: L } = companions;

/** the one explanation, the same everywhere */
export const STAKE_SAYS = "Stake USDC in a market's insurance fund and earn a part of its fees. The fund pays first when a trader owes more than they have, so you can lose your stake.";
/** where a vault and an insurance fund stand side by side */
export const TWO_POTS = "A vault is the other side of every trade and earns or loses with it. The insurance fund only pays when a trader cannot.";
/** the vaults on the Stake page: who may move their money */
export const VAULTS_SAYS = "Only its owner can add to a vault or take out today. Putting money into other people's vaults comes later.";
/** what the program does that the explanation does not say (the late staker: percolator-lean#410, a withdrawal's amount is fixed when it is asked for) */
export const FUND_FINE = "Each market has its own insurance fund, and it pays only for that market. Fees arrive in batches. While somebody waits to withdraw, their amount is fixed: fees that arrive meanwhile stay for those who leave later, also for somebody who staked just now. After a near total loss a fund may take no new stake.";
export const PAST_SAYS = "The last 7 days of fees, counted over a year, against what is in the fund now. It is the past, not a promise.";

export interface Fund {
  market: PublicKey;
  /** what the fund holds now, quote atoms */ money: bigint;
  /** the fund's share of the trading fees, bps, as the market's launch record says; null: no record of ours */ shareBps: bigint | null;
  /** who pays the fees in (the launcher's account for this market): the history names it on every such deposit */ payer: string | null;
  withdrawDelaySlots: bigint; cooldownSlots: bigint;
  /** why no new stake is taken now, as far as the accounts say it */ shut: "used" | "ending" | null;
}

/** how long the money of a stake made now stays at least: the program wants both, so long after the request and so long after the last deposit */
export const waitOf = (f: Pick<Fund, "withdrawDelaySlots" | "cooldownSlots">): bigint => (f.cooldownSlots > f.withdrawDelaySlots ? f.cooldownSlots : f.withdrawDelaySlots);

/** the insurance funds of `markets`, in their order. A market without one is left out; one that cannot be read is counted and left out */
export async function readFunds(ctx: AddonsContext, markets: readonly PublicKey[]): Promise<{ funds: Fund[]; unread: number }> {
  const read = async (keys: readonly PublicKey[]) => { const out = []; for (let i = 0; i < keys.length; i += 100) out.push(...(await ctx.conn.getMultipleAccountsInfo(keys.slice(i, i + 100), "confirmed"))); return out; };
  const { programs, dex, quoteMint } = ctx.lean.deployment, launcher = ctx.dep.launcher;
  const [accounts, cfgs, rows] = await Promise.all([read(markets), ourCfgs(ctx), launcher ? launcherRecordRows(ctx.conn, launcher.program) : []]);
  let unread = 0;
  const seen = markets.flatMap((key, i) => {
    const a = accounts[i];
    try { if (!a || !a.owner.equals(programs.percolator)) return []; const m = parseMarket(Buffer.from(a.data)); return m.bufferAuth && /* a market of another exchange has no fund of this site, and no later read changes that */ m.dex.equals(dex) ? [{ key, data: a.data, m, at: m.bufferAuth }] : []; } catch { unread++; return []; }
  });
  const pools = await read(seen.map((s) => s.at));
  const records = rows.flatMap((r) => { try { const rec = L.parseMarketRecord(Buffer.from(r.account.data)); return isOurs(cfgs, rec) ? [{ rec, record: r.pubkey }] : []; } catch { return []; } });
  const funds = seen.flatMap(({ key, data, m }, i): Fund[] => {
    const pool = pools[i];
    if (!isOurBufferPool({ insuranceModule: programs.insuranceModule, percolator: programs.percolator, dex, quoteMint }, { key, data }, pool)) { unread++; return []; }
    const p = parseInsPool(Buffer.from(pool!.data)), row = recordOfNow(records.filter((r) => r.rec.market.equals(key)), m.marketId);
    return [{
      market: key, money: m.buffer, shareBps: row ? row.rec.bufferBps : null,
      payer: row && launcher ? L.deriveSplitPda(launcher.program, row.record)[0].toBase58() : null,
      withdrawDelaySlots: p.withdrawDelaySlots, cooldownSlots: p.cooldownSlots,
      shut: m.status !== STATUS.ACTIVE ? "ending" : p.totalShares > 0n && m.buffer === 0n ? "used" : null,
    }];
  });
  return { funds, unread };
}

export const WEEK_MS = 7 * 86_400_000;
/** what the indexer gives at most in one answer */
export const ROWS_ASKED = 1000;
/** an event of the indexer: its events are dated `block_time` (only its trades are `created_at`) */
export interface FeeRow { kind: string; actor: string | null; amount: string | null; block_time?: string | null }
export const rowAt = (r: { block_time?: string | null }): number => (r.block_time ? Date.parse(r.block_time) : NaN);
/** when the market at each address was made: an address can be used again, so the newest record counts, in whatever order the list comes */
export function bornOf(rows: readonly { slab_address?: string | null; block_time?: string | null }[]): Map<string, number> {
  const born = new Map<string, number>();
  for (const e of rows) { const at = rowAt(e); if (e.slab_address && at > (born.get(e.slab_address) ?? -Infinity)) born.set(e.slab_address, at); }
  return born;
}
/**
 * What the program paid into the fund in the 7 days before `now`: the sum of its deposits, and nobody else's. `atLeast`: the answer is cut short within the week, so there was more.
 * null: a row cannot be told, and a smaller sum would be a wrong one.
 */
export function feesOfWeek(rows: readonly FeeRow[], payer: string, now: number): { sum: bigint; atLeast: boolean } | null {
  let sum = 0n, oldest = Infinity;
  for (const r of rows) {
    const at = rowAt(r);
    if (Number.isNaN(at)) return null;
    oldest = Math.min(oldest, at);
    if (r.kind !== "buffer_deposit" || r.actor !== payer || at < now - WEEK_MS) continue;
    if (!r.amount || !/^\d{1,20}$/.test(r.amount)) return null;
    sum += BigInt(r.amount);
  }
  return { sum, atLeast: rows.length >= ROWS_ASKED && oldest >= now - WEEK_MS };
}

/** per cent a year from the last week: only with a whole week to work from (the market is that old, and the record holds all of it) and money in the fund */
export function yearlyPct(week: { sum: bigint; atLeast: boolean } | null | undefined, money: bigint, born: number | null | undefined, now: number): number | null {
  if (!week || week.atLeast || money <= 0n || born === null || born === undefined || now - born < WEEK_MS) return null;
  return (Number(week.sum) / Number(money)) * (365 / 7) * 100;
}
