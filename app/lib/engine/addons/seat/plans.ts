/** The transactions of a seat that the wallet signs: open and pay in, take out, and the close that works without price servers. Every plan reads the seat afresh, so a repeat never does a step twice. */
import { rentFor } from "../../rent";
import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY, Transaction, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";
import { PORTFOLIO_SIZE, STATUS, claimResolved, claimable, clearDeadLeg, createProgramAccount, marketsOf, parseMarket, parsePortfolio, resolveMarket, simulateRefresh, withdrawable, type Market, type Portfolio, companions } from "@percolator/lean";
import { TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import type { AddonsContext } from "../context";
import type { EnginePlan } from "../../types";
import { endPress } from "../../send";
import { inDexOf } from "../in-dex";
import { feedProofOf, oldPrice, planCrankRelay, planRcExit, readLimitsInput } from "../views/rc";
import { freeOf } from "./free";
import * as O from "./orders";
import { keyWorks, readSeat, readSeatView } from "./read";
import { askOver, mayAll, owesGain, type Step } from "./way-out";
import { FORCED, GAIN_WAITS, NO_NEW_PRICE, PRICE_IS_BACK, codeText } from "./words";

/** 7 days of 0.4 s */
export const KEY_SLOTS = 1_512_000n;
type Base = { ctx: AddonsContext; pool: O.Pool; wallet: PublicKey };

/** where this browser's key goes: its own place, a free one, or the one that ends first (`replaces` = the device that loses it) */
export function placeFor(s: O.Seat, key: PublicKey): { place: number; replaces?: PublicKey } {
  const own = s.keys.find((k) => k.key.equals(key)); if (own) return { place: own.place };
  for (let place = 0; place < O.KEYS; place++) if (!s.keys.some((k) => k.place === place)) return { place };
  const first = s.keys.reduce((a, b) => (b.end < a.end ? b : a));
  return { place: first.place, replaces: first.key };
}

/** the device that loses its place when this browser is allowed too; null = there is room, or this browser has a place already */
export const loses = (s: O.Seat, mine: PublicKey | null): PublicKey | null => placeFor(s, mine ?? PublicKey.default).replaces ?? null;

/** what a new seat locks up; all of it comes back when the seat is closed */
export async function seatRent(ctx: AddonsContext): Promise<{ seat: number; portfolio: number }> {
  const [seat, portfolio] = await Promise.all([O.SEAT_SIZE, PORTFOLIO_SIZE].map((n) => rentFor(ctx.conn, n)));
  return { seat, portfolio };
}

/** One approval: the seat if there is none, this browser's trading key if it may not trade yet, and money. */
export async function planEnter(a: Base & { key?: PublicKey; amount: bigint }): Promise<EnginePlan & { portfolio: PublicKey; replaces?: PublicKey }> {
  const { ctx, pool, wallet } = a, [{ seat, address }, slot] = await Promise.all([readSeat(ctx, pool, wallet), ctx.conn.getSlot("confirmed")]);
  const now = BigInt(slot), keyEnd = now + KEY_SLOTS, ixs: TransactionInstruction[] = [], signers: Keypair[] = [];
  let portfolio: PublicKey, replaces: PublicKey | undefined;
  if (seat) {
    portfolio = seat.portfolio;
    if (a.key && !keyWorks(seat, a.key, now)) { const p = placeFor(seat, a.key); replaces = p.replaces; ixs.push(O.setKey(pool, { wallet, place: p.place, key: a.key, keyEnd })); }
  } else {
    const kp = Keypair.generate(), [rent, there] = await Promise.all([seatRent(ctx), ctx.conn.getBalance(address, "confirmed")]);
    portfolio = kp.publicKey; signers.push(kp);
    const prepare = O.prepareSeatIxs(pool, { wallet, payer: wallet, lamports: Math.max(0, rent.seat - there) });
    ixs.push(...(there >= rent.seat ? prepare.slice(1) : prepare), createProgramAccount({ payer: wallet, account: portfolio, programId: pool.percolator, space: PORTFOLIO_SIZE, lamports: rent.portfolio }),
      O.openSeat(pool, { wallet, portfolio, ...(a.key ? { key: a.key, keyEnd } : {}) }), O.seatRecord(pool, { payer: wallet, portfolio }));
  }
  if (a.amount > 0n) ixs.push(...await ctx.lean.client.deposit({ portfolio, depositor: wallet, sourceToken: await ctx.lean.quoteTokenAccount(wallet), amount: a.amount }));
  if (!ixs.length) throw new Error("Nothing to do: this browser may trade already.");
  return { label: seat ? (a.amount > 0n ? "deposit" : "allow this browser") : "open your account here", instructions: ixs, signers, portfolio, ...(replaces ? { replaces } : {}) };
}

const mustSeat = async (a: Base) => { const s = await readSeat(a.ctx, a.pool, a.wallet); if (!s.seat) throw new Error("You have no account in this market."); return { address: s.address, seat: s.seat }; };

/** Takes this device off the seat; what it signed before is dead at once. */
export async function planRemoveKey(a: Base & { key: PublicKey }): Promise<EnginePlan> {
  const { seat } = await mustSeat(a), k = seat.keys.find((x) => x.key.equals(a.key));
  if (!k) throw new Error("This device was removed already.");
  return { label: "remove a device", signers: [], instructions: [O.setKey(a.pool, { wallet: a.wallet, place: k.place })] };
}

export { inDexOf };

/**
 * What anybody may send so that a market pays the gain it still owes a seat without a position. Core pays a market's gains all or not at all, out of losses that are settled, and the
 * pool's own loss is settled only when somebody touches the pool: that comes first. In a market that has ended the pool's position goes too, and once it is empty the gain is claimed.
 */
async function releaseGain(ctx: AddonsContext, pool: O.Pool, account: PublicKey, book: Portfolio, was: ReadonlyMap<string, Market>, slot: bigint): Promise<{ ixs: TransactionInstruction[]; markets: ReadonlyMap<string, Market>; /** the gain is claimed: the account holds nothing in the market after it */ claims: boolean; /** and it is this much; null = only the program knows */ pays: bigint | null }> {
  const nothing = { ixs: [], markets: was, claims: false, pays: 0n }, id = pool.market.toBase58(), core = pool.percolator, leg = book.legs.find((l) => l.market.equals(pool.market) && l.rawBasis === 0n && l.posPnl > 0n), first = was.get(id);
  if (!leg || !first) return nothing;
  const claim = claimResolved(core, { market: pool.market, portfolio: account, place: leg.index });
  if (first.status === STATUS.RESOLVED) return { ...nothing, ixs: [claim], claims: true, pays: claimable(first, leg.posPnl) };
  const s = await ctx.lean.client.snapshot([pool.lpPortfolio]).catch(() => null), lp = s?.portfolio(pool.lpPortfolio), held = lp?.legs.find((l) => l.market.equals(pool.market));
  const r = lp && held ? simulateRefresh(lp, s!.markets, slot) : null, ixs: TransactionInstruction[] = r?.ok ? [O.fresh(pool, pool.lpPortfolio)] : [], m = r?.ok ? r.markets.get(id)! : first;
  if (first.status === STATUS.WINDDOWN) {
    const goes = !!r?.ok && held!.rawBasis > 0n; if (goes) ixs.push(clearDeadLeg(core, { market: pool.market, portfolio: pool.lpPortfolio }));
    if (m.activeLegs === (goes ? 1n : 0n)) return { ixs: [...ixs, resolveMarket(core, { market: pool.market }), claim], markets: was, claims: true, pays: null };
  }
  return ixs.length ? { ixs, markets: r?.ok ? new Map([...was, [id, m]]) : was, claims: false, pays: 0n } : nothing;
}
/** seconds by the program's clock until an ask may be taken back; one that the pool asked: PUSH_LIFE slots */
export const DROP_AFTER = 20n;
/**
 * The transaction's step that takes an asked close back. The page counts slots, and where they are faster than usual it offers this before the program allows it (1052). So the chain's own clock
 * is asked first, and what is missing is waited for here: the wallet is never asked to sign what would be refused. Without a readable clock the program decides.
 */
async function dropWhenDue(a: Base, address: PublicKey, seat: O.Seat, tries = 20): Promise<TransactionInstruction> {
  for (let i = 0; ; i++) {
    const clock = (await a.ctx.conn.getAccountInfo(SYSVAR_CLOCK_PUBKEY, "confirmed").catch(() => null))?.data;
    if (!clock || clock.length < 40) break;
    const d = new DataView(clock.buffer, clock.byteOffset, clock.byteLength); if (O.forced(seat) ? d.getBigUint64(0, true) > seat.askSlot + O.PUSH_LIFE : d.getBigInt64(32, true) > seat.askTime + DROP_AFTER) break;
    if (i >= tries) throw new Error(codeText(1052));
    await new Promise((r) => setTimeout(r, 1_000));
  }
  return O.dropClose(a.pool, { seat: address, signer: a.wallet });
}
/**
 * Money out to the wallet. Without `amount`: all that is free; with nothing left behind the seat goes too and its rent comes back. A close that is still asked with nothing left to close is taken
 * back first: until then the program pays nothing out (1042). `claims`: a gain comes into the account with it, for the next withdrawal.
 */
export async function planLeave(a: Base & { amount?: bigint }): Promise<EnginePlan & { amount: bigint; closes: boolean; claims: boolean }> {
  const { pool, wallet } = a, ctx = inDexOf(a.ctx, pool.dex), { address, seat } = await mustSeat(a), c = ctx.lean.client;
  const [s, dex] = await Promise.all([c.snapshot([seat.portfolio]), c.getDex()]);
  const book = s.portfolio(seat.portfolio), open = book.legs.some((l) => l.rawBasis > 0n), owed = !open && owesGain(book, s.markets, s.slot);
  const help = owed ? await releaseGain(ctx, pool, seat.portfolio, book, s.markets, s.slot) : { ixs: [], markets: s.markets, claims: false, pays: 0n };
  // a claim empties the account's place in the market: then there is nothing left to refresh before the money goes out
  const free = help.claims ? { amount: book.capital + (help.pays ?? 0n) } : withdrawable(book, help.markets, s.slot), after = simulateRefresh(book, help.markets, s.slot);
  // a gain that stays unpaid keeps the account open: Core closes only an empty one, and the money that is free does not wait for it
  const empty = help.claims ? help.pays !== null : after.ok && !after.portfolio.legs.length && after.portfolio.capital === free.amount;
  // with a position the pool wants more left behind than Core does
  const [now, rules] = open ? await Promise.all([readSeatView(ctx, pool, wallet), readLimitsInput(ctx, pool.cfg, seat.portfolio)]) : [null, null];
  const most = now && rules ? freeOf(now.account, rules.input, now.core)! : free.amount, top = most < free.amount ? most : free.amount;
  const amount = a.amount ?? top, closes = a.amount === undefined && !open && empty;
  if (amount <= 0n && !closes && !help.claims) throw new Error(!open ? GAIN_WAITS : [...s.markets.values()].some((m) => m.status === STATUS.ACTIVE && s.slot > m.lastOracleSlot + m.maxStaleness) ? "Nothing can be withdrawn while this market's price is too old: with a position open, the program first needs a fresh price." : "Nothing can be withdrawn right now: your money here is the margin of your position.");
  if (amount > top) throw new Error("That is more than you can take out right now.");
  const dest = getAssociatedTokenAddressSync(dex.quoteMint, wallet), taken = seat.asked && !open ? await dropWhenDue(a, address, seat) : null;
  return {
    label: "withdraw", signers: [], amount, closes, claims: help.claims && help.pays === null,
    instructions: [
      ...(taken ? [taken] : []),
      ...help.ixs,
      createAssociatedTokenAccountIdempotentInstruction(wallet, dest, wallet, dex.quoteMint),
      ...(amount > 0n ? O.seatWithdraw(pool, { wallet, portfolio: seat.portfolio, holds: book.legs.length > 0 && !help.claims, dest, mint: dex.quoteMint, vault: dex.vault, tokenProgram: TOKEN_PROGRAM_ID, amount }) : []),
      ...(closes ? [O.closeSeat(pool, { wallet, portfolio: seat.portfolio })] : []),
    ],
  };
}

/** is this market's price one of Pyth's (and not a token feed of ours)? Not known = no */
export const onPyth = async (ctx: AddonsContext, market: PublicKey): Promise<boolean> => { const p = await feedProofOf(ctx, market).catch(() => undefined); return !!p && !p.crank; };
/** The wish to close, on the chain. Without `worst`: at whatever the price is. One that ran out is taken back in the same transaction. While the pool closes the position: all of it, at whatever the price is, and only once. */
export async function planAskClose(a: Base & { worst?: bigint }): Promise<EnginePlan> {
  const { address, seat } = await mustSeat(a), over = seat.asked && askOver(seat, BigInt(await a.ctx.conn.getSlot("confirmed")), await onPyth(a.ctx, a.pool.market)), all = !over && mayAll(seat);
  if (seat.asked && !over && !all) throw new Error(O.forced(seat) ? FORCED : "You asked for a close already.");
  return { label: "ask for a close", signers: [], instructions: [...(over ? [await dropWhenDue(a, address, seat)] : []), O.askClose(a.pool, { seat: address, signer: a.wallet, qty: O.ALL, ...(all ? {} : { worst: a.worst }) })] };
}
export async function planDropClose(a: Base): Promise<EnginePlan> {
  const { address, seat } = await mustSeat(a);
  if (!seat.asked) throw new Error("There is no close to cancel: it has been filled or cancelled.");
  return { label: "cancel the close", signers: [], instructions: [await dropWhenDue(a, address, seat)] };
}
/** Fills the asked close at the price the market's own feed agreed on after it. Anybody may send it; the keeper does. Where no keeper looks after the market any more, its own price is too old for Core (106): then the price update goes first. Only then, since the relay refuses it (300) on a feed that is old for it and still young enough for the close. */
export async function planSettleClose(a: Base): Promise<EnginePlan> {
  const { ctx, pool } = a, { address, seat } = await mustSeat(a);
  if (!seat.asked) throw new Error("There is no close to finish: it has been filled or cancelled.");
  const proof = await feedProofOf(ctx, pool.market);
  if (typeof proof !== "object") throw new Error("This market's price source could not be read. Try again in a moment.");
  const [{ value: infos, context }, old] = await Promise.all([ctx.conn.getMultipleAccountsInfoAndContext([seat.portfolio, pool.lpPortfolio, proof.feed], "confirmed"), proof.crank ? oldPrice(ctx, pool.market) : null]);
  // a token's feed: only a price that is younger than the ask by PUSH_DELAY slots, and not itself PUSH_AGE old, fills it. Without one the wallet is not asked to sign what would be refused
  const feed = proof.crank && infos[2]?.data.length === companions.pushFeed.FEED_SIZE ? companions.pushFeed.parseFeed(Buffer.from(infos[2].data)) : null, { PUSH_DELAY, PUSH_AGE } = companions.poolOrders;
  if (feed && (feed.publishSlot < seat.askSlot + PUSH_DELAY || feed.publishSlot + PUSH_AGE < BigInt(context.slot))) throw new Error(NO_NEW_PRICE);
  const fresh = [seat.portfolio, pool.lpPortfolio].filter((_, i) => infos[i] && marketsOf(parsePortfolio(Buffer.from(infos[i]!.data))).length > 0).map((k) => O.fresh(pool, k));
  return { label: "finish the close", signers: [], instructions: [...(proof.crank && old ? [proof.crank] : []), ...fresh, O.settleClose(pool, { seat: address, portfolio: seat.portfolio, relayCfg: proof.relayCfg, price: proof.feed })] };
}
/** A position that no order can end (way-out.ts "clear"): Core's own clearing does. It never ends a market */
export async function planClear(a: Base): Promise<EnginePlan> {
  const { seat } = await mustSeat(a), p = await planRcExit(inDexOf(a.ctx, a.pool.dex), { owner: a.wallet, account: seat.portfolio, cfgAddress: a.pool.cfg });
  return { ...p, label: "clear the position away" };
}
/** Would the market take a price now? Asked of the chain with the price update that anybody may send, unsigned. A relay that holds an update back answers without an error, so what counts is whether the market's own price is newer after it */
async function priceComes(ctx: AddonsContext, market: PublicKey, wallet: PublicKey): Promise<boolean> {
  const proof = await feedProofOf(ctx, market); if (!proof) return false;
  const { instructions } = await planCrankRelay(ctx, { cfg: proof.relayCfg }), before = await ctx.conn.getAccountInfo(market, "confirmed"), tx = new Transaction().add(...instructions);
  tx.feePayer = wallet; tx.recentBlockhash = PublicKey.default.toBase58();
  const { value } = await ctx.conn.simulateTransaction(new VersionedTransaction(tx.compileMessage()), { replaceRecentBlockhash: true, sigVerify: false, commitment: "confirmed", accounts: { encoding: "base64", addresses: [market.toBase58()] } });
  const after = value.accounts?.[0]?.data?.[0];
  return !value.err && !!before && !!after && parseMarket(Buffer.from(after, "base64")).lastOracleSlot > parseMarket(Buffer.from(before.data)).lastOracleSlot;
}
/**
 * "End the market and leave": nobody prices the market any more, so no close can fill. It ends for everybody, and the position goes at its last price. The only plan of this app that ends a
 * market (send.ts refuseEnd), and only for somebody with a position in it, while Core itself calls the price too old and no new one can be had: all of it asked at the press.
 */
export async function planEnd(a: Base): Promise<EnginePlan> {
  const ctx = inDexOf(a.ctx, a.pool.dex), { seat } = await mustSeat(a), old = await oldPrice(ctx, a.pool.market);
  if (!old || await priceComes(ctx, a.pool.market, a.wallet)) throw new Error(PRICE_IS_BACK);
  const p = await planRcExit(ctx, { owner: a.wallet, account: seat.portfolio, cfgAddress: a.pool.cfg, mayEnd: true });
  return { ...p, label: "end the market and leave", ends: endPress(a.pool.market) };
}
/** the transaction of each step that way-out.ts offers */
export const planOf: Record<Step, (a: Base) => Promise<EnginePlan>> = {
  close: planAskClose, again: planAskClose, all: planAskClose, finish: planSettleClose, cancel: planDropClose, clear: planClear, end: planEnd, take: planLeave, part: planLeave,
};
export type FeedProof = companions.riskController.FeedProof;
