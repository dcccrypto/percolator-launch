/**
 * What the creator of a market started it with in its insurance fund: this site does not offer it back while the market runs. A rule of this site for now, not of the programs, which hold one
 * receipt with shares and pay its owner. A stake that went into the lock of the OpeningStake program (launcher/lock.ts) is held by that program: then this rule has nothing to hold (heldInLock).
 *
 * Whether it holds is not taken from a list, because a list can come back short and what it leaves out is not thereby free. It is read from two accounts by their addresses: the market's
 * settings at (market, this wallet), made, which only that wallet can have done, and the market itself. How much it holds is an amount of money, the wallet's first deposit into the fund in the recorded
 * history (the indexer), as for the money a vault is started with (start-money.ts). What cannot be read is not guessed: then nothing of the stake is offered, and the page says so.
 */
import { PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import { STATUS, companions, parseMarket } from "@percolator/lean";
import { indexerUrl } from "../../indexer-url";
import type { AddonsContext } from "../context";
import type { Free } from "../launcher/lock";
import { MIN_BUFFER } from "../token-launch/terms";
import { lockDate } from "./lock";
import { endSlots } from "../seat/way-out";
import { clockSecs, lockEnded, lockOf } from "./lock";

/** does the rule hold in this market for this wallet: no | the market runs | it has ended and positions are open */
export type Hold = false | "runs" | "ending";
/** the same before and after the read */
export type Own = Hold | "unread";

type Core = Pick<ReturnType<typeof parseMarket>, "status" | "oiLong" | "oiShort" | "rawBasisLong" | "rawBasisShort" | "activeLegs" | "lastOracleSlot">;
/**
 * `made`: the wallet's settings are at the address of (market, wallet). `m`: the market, null = gone. Free: not the wallet's or never opened (no settings), gone, settled; and, with no position
 * open, ended or without a price for a day. `lockOver`: the end of the vault's lock has come (lock.ts): nobody opens there again, so the market has ended for this rule.
 */
export function holdOf(made: boolean, m: Core | null, slot: bigint, lockOver = false): Hold {
  if (!made || !m || m.status >= STATUS.RESOLVED) return false;
  const none = !(m.oiLong > 0n || m.oiShort > 0n || m.rawBasisLong > 0n || m.rawBasisShort > 0n || m.activeLegs > 0n);
  if (m.status !== STATUS.ACTIVE || lockOver) return none ? false : "ending";
  return none && slot - m.lastOracleSlot > endSlots() ? false : "runs";
}
/** what starting a market puts under the rule, said before money goes in while no rule holds yet and one still can: what is read there does not say whether the wallet is the one it will hold for */
export const MAY_STAY = "If you started this market, what you first put in this fund stays in while it runs, a rule of this site for now. Otherwise you can ask to withdraw at any time";

/** the market's creator is known, and is another wallet: what is said for a creator alone is not said to this one */
export const othersMarket = (wallet: PublicKey | null, ...makers: (PublicKey | null | undefined)[]): boolean => !!wallet && makers.some(Boolean) && !makers.some((k) => k?.equals(wallet));

/** what settings that were made start with. An account that only belongs to their program proves nothing: anybody can leave an empty one at any wallet's address, and only that wallet can make settings in it */
const MADE = Buffer.from("PLRC");
/** `later`: no rule now in a market that is active: it may come to hold (not opened yet, or no price for a day), or the wallet is not the one it holds for */
/** `notice`: the wallet's pool here has the program's lock, so its public notice can be given (lock.ts) */
export async function readStand(ctx: AddonsContext, market: PublicKey, wallet: PublicKey): Promise<{ hold: Hold; later: boolean; notice?: boolean }> {
  const risk = ctx.dep.risk?.program; if (!risk) return { hold: false, later: false }; // no program that could hold a market's settings: no market of anybody's here
  const [settings] = companions.riskController.deriveRiskCfg(risk, market, wallet);
  const [[made, account, clock], slot] = await Promise.all([ctx.conn.getMultipleAccountsInfo([settings, market, SYSVAR_CLOCK_PUBKEY], "confirmed"), ctx.conn.getSlot("confirmed")]);
  let m: Core | null = null;
  // as the market list takes it (rc.ts MarketGone): no account of the program, or one that is no longer a market, is a closed market
  if (account?.owner.equals(ctx.lean.deployment.programs.percolator)) { try { m = parseMarket(Buffer.from(account.data)); } catch { m = null; } }
  const mine = !!made?.owner.equals(risk) && made.data.subarray(0, MADE.length).equals(MADE);
  // (the chain's clock, not this computer's; not read = the end has not come)
  const now = clockSecs(clock?.data), over = mine && now !== null && lockEnded(made!.data, now), hold = holdOf(mine, m, BigInt(slot), over);
  return { hold, later: !hold && !over && m?.status === STATUS.ACTIVE, notice: mine && lockOf(made!.data) !== null };
}
export const readHold = async (ctx: AddonsContext, market: PublicKey, wallet: PublicKey): Promise<Hold> => (await readStand(ctx, market, wallet)).hold;

const until = (own: Own) => (own === "ending" ? "until the positions are closed or the market is settled" : "while the market runs");
/** when it stays in and when it comes back, the same everywhere it is said in full */
const when = (notice: boolean) => `while the market runs, and after it ends until it is settled or no position is open. After a day without a price${notice ? ", or 7 days after your public notice," : ""} it can be asked back too, when no position is open`;
export const staysLine = (kept: string, own: Own): string => `${kept} stays in ${until(own)}. A rule of this site for now.`;
export const staysHelp = (notice: boolean): string => `This site keeps as much in this insurance fund as you started the market with, ${when(notice)}. A rule of this site for now: the program does not hold it.`;
/** a request that is there and is for more than may leave now: the rule came to hold, or a loss or another request made less free. Which of them is not guessed */
export const askedTooMuch = (own: Own): string => `The request is for more than this site offers now, ${until(own)}. Press Keep staking. A rule of this site for now.`;
export const UNREAD_AT_PRESS = "What stays in could not be read just now, so nothing was sent. Press again.";
/** said before a launch */
export const STAKE_RULE = `What you start with in the insurance fund stays in ${when(true)}. A rule of this site for now.`;
/** the opening stake went into the program's lock, and was no smaller than a launch here puts in: the program keeps what the market was started with, and what was added beside it is free, also once the lock has paid out */
export const heldInLock = (rows: readonly { lock?: { amount: bigint }; beside?: bigint }[]): boolean => rows.some((s) => (s.lock?.amount ?? s.beside ?? 0n) >= MIN_BUFFER);
/** until when the program holds a stake that is in its lock. The market's end alone is enough too when a notice stands: it is not said then, because the notice's date is what is near */
export const heldUntil = (f: Free): string => (f.at === "positions" ? "until nobody has a position in this market" : f.noPool ? "until the market has ended and is settled" : f.end === null ? "until the market has ended and is settled, or until 7 days after a public notice and nobody has a position" : `until ${lockDate(f.end)} and nobody has a position`);
/** said before a launch that puts the stake into the lock */
export const HELD_RULE = "The program holds what you start with in the insurance fund until the market has ended and is settled, or until 7 days after a public notice and nobody has a position. Only you can give that notice. Until then it pays traders' losses, so it can get smaller.";
/** the page said the above, and the stake went in without the lock */
export const PLAIN_SAYS = "Your insurance stake went in without the program's lock. It stays in while the market runs, a rule of this site for now.";
export const OPENING_READING = "Reading what you started with. Nothing is offered until then.";
export const OPENING_UNREAD = "What you started with could not be read, so none of this stake is offered now. This page asks again on its own.";
export const MARKET_UNREAD = "The market is not read yet. Nothing is offered until it is.";

/** the first deposit of a fund leaves this many shares behind for good, worth as many millionths of a dollar as they cost */
const LEFT_BEHIND = 1_000n;
/** the longest list the indexer gives. As many rows as this may not hold the first deposit any more */
const MOST = 1000;
interface Deposit { amount?: string | number | null; slot?: string | number | null; ix_index?: number | null; actor?: string | null; slab_address?: string | null }

/** what the creator started with: the money of the first deposit. "none": the history holds no deposit of theirs; null: it does not say */
export function openingAmount(rows: readonly Deposit[], market: string, creator: string): bigint | "none" | null {
  if (rows.length >= MOST) return null;
  const own = rows.filter((r) => r.actor === creator && r.slab_address === market);
  if (!own.length) return "none";
  if (own.some((r) => r.slot == null || !/^\d+$/.test(String(r.amount)))) return null;
  const amount = BigInt(own.reduce((a, b) => ((Number(b.slot) - Number(a.slot) || (b.ix_index ?? 0) - (a.ix_index ?? 0)) < 0 ? b : a)).amount!);
  return amount > LEFT_BEHIND ? amount - LEFT_BEHIND : 0n;
}
export async function readOpening(market: string, creator: string, f: typeof fetch = fetch): Promise<bigint | "none" | null> {
  const base = indexerUrl(); if (!base) return null;
  const r = await f(`${base}/lean/events?market=${market}&actor=${creator}&kind=buffer_deposit&limit=${MOST}`, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`indexer HTTP ${r.status}`);
  const j = (await r.json()) as { events?: unknown };
  if (!Array.isArray(j.events)) throw new Error("not a list");
  return openingAmount(j.events as Deposit[], market, creator);
}
/**
 * The money of each of the wallet's receipts in one fund that stays in: what is left of `opening` after the others have held their part. `asked`: what a receipt's request is taking out, which
 * holds nothing. The answer does not turn on the order of the receipts. `opening` null = not known: all of it.
 */
export function keptOf(rows: readonly { worth: bigint; asked: bigint }[], opening: bigint | null): bigint[] {
  if (opening === null) return rows.map((r) => r.worth);
  const stays = rows.reduce((a, r) => a + r.worth - r.asked, 0n);
  return rows.map((r) => { const k = opening - (stays - (r.worth - r.asked)); return k <= 0n ? 0n : k < r.worth ? k : r.worth; });
}
