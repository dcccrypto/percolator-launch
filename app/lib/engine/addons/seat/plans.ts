/** The transactions of a seat that the wallet signs: open and pay in, take out, and the close that works without price servers. Every plan reads the seat afresh, so a repeat never does a step twice. */
import { rentFor, balanceAt } from "../../rent";
import { ComputeBudgetProgram, Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY, Transaction, VersionedTransaction, type TransactionInstruction } from "@solana/web3.js";
import { PORTFOLIO_SIZE, STATUS, createProgramAccount, marketsOf, parseMarket, parsePortfolio, resolveMarket, simulateRefresh, startWindDown, withdrawable, type Market, type Portfolio, companions, SIDE } from "@percolator/lean";
import { TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import type { AddonsContext } from "../context";
import type { EnginePlan } from "../../types";
import { ENGINE_TX_COMPUTE_UNITS, endPress } from "../../send";
import { feedProofOf, oldPrice, parseOwnedRiskCfg, planCrankRelay, planRcExit, readLimitsInput } from "../views/rc";
import { freeOf } from "./free";
import * as O from "./orders";
import { keyWorks, poolOf, readSeat, readSeatView, type SeatView } from "./read";
import { askWorst } from "./flow";
import { heldOf } from "./entry";
import { hasPool, hasVault, readLock, stakeLockOf } from "../launcher/lock";
import { nobodyIn, stakeEnd } from "../my-money";
import { sameSize } from "../../press";
import { askOver, endSlots, mayAll, owesGain, ownWish, paysOut, poolAlive, type Step } from "./way-out";
import { FRONT, UNREAD, freeing, gainStuck, readCrowd, unpaid, wayOf, type Way } from "../held";
import { FORCED, NOT_AS_SHOWN, GAIN_COMES, NOT_NEEDED, GAIN_WAITS, OUT_ALREADY, laterEmpty, noPriceYet, NO_NEW_PRICE, NOT_IN_TIME, OWES_MORE, PRICE_IS_BACK, TOO_MUCH_NOW, codeText } from "./words";
import { slotsToText } from "../../slot-time";
import { ANSWER_MS, orUndefined } from "../../within";

/** how long a trading key works, in slots: 7 days at 0.4 s a slot, about 4 where slots are shorter (the words say which) */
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
export async function planEnter(a: Base & { key?: PublicKey; amount: bigint; /** the page shows no account of this wallet here: what a new one needs is then read beside the account, not after it. The plan is made of the chain's answers either way */ fresh?: boolean }): Promise<EnginePlan & { portfolio: PublicKey; replaces?: PublicKey; /** this transaction also writes a key on a seat that is there, which takes one order number (program op 12) */ takesNumber?: true }> {
  const { ctx, pool, wallet } = a, kp = Keypair.generate(); // the account's own address, where a new one is made
  const payIn = async (to: PublicKey): Promise<TransactionInstruction[]> => (a.amount > 0n ? ctx.lean.client.deposit({ portfolio: to, depositor: wallet, sourceToken: await ctx.lean.quoteTokenAccount(wallet), amount: a.amount }) : []);
  const forNew = () => Promise.all([seatRent(ctx), balanceAt(ctx.conn, O.deriveSeat(pool.program, pool.cfg, wallet)[0], "confirmed"), payIn(kp.publicKey)]); // side by side: somebody waits for the wallet to open
  const early = a.fresh ? forNew() : undefined; early?.catch(() => {}); // where the account is there after all, nobody looks at these
  const [{ seat }, slot] = await Promise.all([readSeat(ctx, pool, wallet), ctx.conn.getSlot("confirmed")]);
  const now = BigInt(slot), keyEnd = now + KEY_SLOTS, ixs: TransactionInstruction[] = [], signers: Keypair[] = [];
  let portfolio: PublicKey, replaces: PublicKey | undefined, takesNumber: true | undefined;
  if (seat) {
    portfolio = seat.portfolio;
    // the program takes an asked close back when a key is written (SetKey). That is not what somebody presses who pays in, and no order goes through before the close is over: the money goes in alone
    if (a.key && !keyWorks(seat, a.key, now) && !(ownWish(seat) && !askOver(seat, now))) { const p = placeFor(seat, a.key); replaces = p.replaces; takesNumber = true; ixs.push(O.setKey(pool, { wallet, place: p.place, key: a.key, keyEnd })); }
  } else {
    const [rent, there, money] = await (early ?? forNew());
    portfolio = kp.publicKey; signers.push(kp);
    const prepare = O.prepareSeatIxs(pool, { wallet, payer: wallet, lamports: Math.max(0, rent.seat - there) });
    ixs.push(...(there >= rent.seat ? prepare.slice(1) : prepare), createProgramAccount({ payer: wallet, account: portfolio, programId: pool.percolator, space: PORTFOLIO_SIZE, lamports: rent.portfolio }),
      O.openSeat(pool, { wallet, portfolio, ...(a.key ? { key: a.key, keyEnd } : {}) }), O.seatRecord(pool, { payer: wallet, portfolio }), ...money);
  }
  if (seat) ixs.push(...await payIn(portfolio));
  if (!ixs.length) throw new Error(seat && a.key && !keyWorks(seat, a.key, now) ? codeText(1042) : "Nothing to do: this browser may trade already.");
  return { label: seat ? (a.amount > 0n ? "deposit" : "allow this browser") : "open your account here", instructions: ixs, signers, portfolio, ...(replaces ? { replaces } : {}), ...(takesNumber ? { takesNumber } : {}) };
}

const mustSeat = async (a: Base, none = "You have no account in this market.") => { const s = await readSeat(a.ctx, a.pool, a.wallet); if (!s.seat) throw new Error(none); return { address: s.address, seat: s.seat }; };

/** Takes this device off the seat: from then on the program takes nothing that it signed. (What another device signed for the seat's next number can fill after it: percolator-lean#106. This app never signs ahead.) */
export async function planRemoveKey(a: Base & { key: PublicKey }): Promise<EnginePlan> {
  const { seat } = await mustSeat(a), k = seat.keys.find((x) => x.key.equals(a.key));
  if (!k) throw new Error("This device was removed already.");
  return { label: "remove a device", signers: [], instructions: [O.setKey(a.pool, { wallet: a.wallet, place: k.place })] };
}

/** what goes in front of a withdrawal of a gain that is still owed (held.ts). What cannot be read holds nothing up: what is free goes out without it */
const releaseGain = async (ctx: AddonsContext, pool: O.Pool, address: PublicKey, book: Portfolio, markets: ReadonlyMap<string, Market>, slot: bigint, most = FRONT): Promise<Way | null> => {
  const market = markets.get(pool.market.toBase58()); return market ? freeing(ctx, pool, { address, book }, { market, slot, cfg: { rcLong: 0n, rcShort: 0n } }, most) : null;
};
/** seconds by the program's clock until the owner's ask may be taken back; the pool's own close: PUSH_LIFE slots */
export const DROP_AFTER = 20n;
/** may it be taken back now? null: the chain's clock cannot be read */
async function dropDue(a: Base, seat: O.Seat): Promise<boolean | null> {
  const clock = (await a.ctx.conn.getAccountInfo(SYSVAR_CLOCK_PUBKEY, "confirmed").catch(() => null))?.data; if (!clock || clock.length < 40) return null;
  const d = new DataView(clock.buffer, clock.byteOffset, clock.byteLength);
  return ownWish(seat) ? d.getBigInt64(32, true) > seat.askTime + DROP_AFTER : d.getBigUint64(0, true) > seat.askSlot + O.PUSH_LIFE;
}
/**
 * The transaction's step that takes an asked close back. The page counts slots, and where they are faster than usual it offers this before the program allows it (1052). So the chain's own clock
 * is asked first, and what is missing is waited for here: the wallet is never asked to sign what would be refused. Without a readable clock the program decides.
 */
async function dropWhenDue(a: Base, address: PublicKey, seat: O.Seat, tries = 20): Promise<TransactionInstruction> {
  for (let i = 0; ; i++) {
    if ((await dropDue(a, seat)) !== false) break;
    if (i >= tries) throw new Error(codeText(1052));
    await new Promise((r) => setTimeout(r, 1_000));
  }
  return O.dropClose(a.pool, { seat: address, signer: a.wallet });
}
/**
 * Money out to the wallet. Without `amount`: all that is free; with nothing left behind the seat goes too and its rent comes back. A close that is still asked with nothing left to close is taken
 * back first: until then the program pays nothing out (1042). While the pool closes the seat it does pay, and only the empty account stays until that has run out. `claims`: a gain comes
 * into the account with it, for the next withdrawal.
 */
export async function planLeave(a: Base & { amount?: bigint; /** the account is not closed with it (sendLeave) */ stays?: boolean; /** nor is a gain asked for that the market still owes: the person's own money alone, unless it is next to nothing beside that gain */ own?: boolean; /** the position that has to be left then, signed: an answer from before a close is not taken for the state after it */ held?: bigint }): Promise<Leave> {
  const p = await leave(a, true); if (!p.helped) return p;
  // what is done for others in front of it must never keep a person's own money: if the chain would not take it, the withdrawal goes without
  return (await wouldLand(a.ctx, a.wallet, p.instructions).catch(() => true)) ? p : leave(a, false);
}
export type Leave = EnginePlan & { amount: bigint; closes: boolean; claims: boolean; /** not all of the gain is paid by it, and the next press goes on */ more: boolean; /** so many of the others are still to be settled then */ left: number; /** steps for a gain that is owed are in it */ helped: boolean; /** what of the gain the market could not pay */ cut?: bigint; /** the money went alone: the account is still there. "changed": and not because somebody put money into it */ kept?: boolean | "changed" | "gain"; /** a gain is in it, or steps for one: as with `closes`, others can make the chain refuse that */ others?: boolean };
async function leave(a: Base & { amount?: bigint; stays?: boolean; own?: boolean; held?: bigint }, helps: boolean): Promise<Leave> {
  const { ctx, pool, wallet } = a, { address, seat } = await mustSeat(a, OUT_ALREADY), c = ctx.lean.client;
  const isOther = (x: Awaited<ReturnType<typeof c.snapshot>>) => a.held !== undefined && (a.held !== 0n) !== x.portfolio(seat.portfolio).legs.some((l) => l.rawBasis > 0n);
  let [s, dex] = await Promise.all([c.snapshot([seat.portfolio]), c.getDex()]);
  for (let i = 0; i < 4 && isOther(s); i++) { await new Promise((r) => setTimeout(r, 400)); s = await c.snapshot([seat.portfolio]); } // a node that is not there yet
  if (isOther(s)) throw new Error(NOT_AS_SHOWN);
  const book = s.portfolio(seat.portfolio), open = book.legs.some((l) => l.rawBasis > 0n), owed = !open && owesGain(book, s.markets, s.slot);
  const alone = !!a.own && !open && a.amount === undefined && book.capital * 100n >= book.legs.reduce((n, l) => (l.posPnl > 0n ? n + l.posPnl : n), 0n);
  // an amount that is there already needs none of it, and neither does the person's own money when it goes alone
  const way = owed && helps && !alone && (a.amount === undefined || a.amount > withdrawable(book, s.markets, s.slot).amount) ? await releaseGain(ctx, pool, seat.portfolio, book, s.markets, s.slot) : null;
  // others are settled in it as well: what the claim brings goes out with the next press, when the chain has said how much it is
  const claims = !!way?.claims, sure = claims && !way!.who.length, help = { ixs: way?.steps ?? [], markets: way && !claims ? new Map([...s.markets, ...way.markets]) : s.markets, claims, pays: sure ? way!.pays : 0n, more: !claims && !!way?.who.length && (way.left > 0 || way.book.legs.some((l) => l.posPnl > 0n)), left: way?.left ?? 0, cut: way?.cut ?? 0n };
  // a claim empties the account's place in the market: then there is nothing left to refresh before the money goes out
  const free = claims ? { amount: book.capital + help.pays } : withdrawable(book, help.markets, s.slot), after = simulateRefresh(book, help.markets, s.slot);
  // a gain that stays unpaid keeps the account open: Core closes only an empty one, and the money that is free does not wait for it
  const empty = claims ? sure : after.ok && !after.portfolio.legs.length && after.portfolio.capital === free.amount;
  // with a position the pool wants more left behind than Core does
  const isNot = (v: SeatView | null) => a.held !== undefined && !!v && !sameSize(heldOf(v), a.held);
  let [now, rules] = open ? await Promise.all([readSeatView(ctx, pool, wallet), readLimitsInput(ctx, pool.cfg, seat.portfolio)]) : [null, null];
  for (let i = 0; i < 4 && isNot(now); i++) { await new Promise((r) => setTimeout(r, 400)); [now, rules] = await Promise.all([readSeatView(ctx, pool, wallet), readLimitsInput(ctx, pool.cfg, seat.portfolio)]); }
  if (isNot(now)) throw new Error(NOT_AS_SHOWN);
  // an amount that was worked out a moment ago had its reserve for a price that moves taken off then: it is held to what the program lets go now, not to that with a second reserve
  const most = now && rules ? freeOf(now.account, rules.input, now.core, a.amount === undefined ? undefined : 0n)! : free.amount, top = most < free.amount ? most : free.amount;
  // the pool's close is on it and still young: the money goes, the account can only be closed later (1042)
  const held = seat.forced && paysOut(seat, s.slot) && !askOver(seat, s.slot);
  const mine = alone && book.capital > 0n && book.capital < top; // what is owed and unpaid is not in `capital`
  const amount = a.amount ?? (mine ? book.capital : top), all = a.amount === undefined && !open && empty && !held, closes = all && !((a.stays || alone) && amount > 0n);
  if (held && amount <= 0n && !help.claims && !help.more && !open) throw new Error(laterEmpty());
  if (amount <= 0n && !closes && !help.claims && !help.more) throw new Error(!open ? GAIN_WAITS : [...s.markets.values()].some((m) => m.status === STATUS.ACTIVE && s.slot > m.lastOracleSlot + m.maxStaleness) ? "No money can go out while this market's price is too old: with a position open, the program first needs a fresh price." : "No money can go out right now: all of it stands behind your position.");
  if (amount > top) throw new Error(TOO_MUCH_NOW);
  const dest = getAssociatedTokenAddressSync(dex.quoteMint, wallet), taken = seat.asked && !open && !held ? await dropWhenDue(a, address, seat) : null;
  return {
    label: "withdraw", signers: [], amount, closes, claims: claims && !sure, more: help.more, left: help.left, helped: help.ixs.length > 0, others: help.ixs.length > 0 || (!open && a.amount === undefined && amount > book.capital), ...(help.cut ? { cut: help.cut } : {}), ...(alone && (mine || (owed && amount <= book.capital)) ? { kept: "gain" as const } : all && !closes ? { kept: true } : {}),
    instructions: [
      ...(taken ? [taken] : []),
      ...help.ixs,
      createAssociatedTokenAccountIdempotentInstruction(wallet, dest, wallet, dex.quoteMint),
      ...(amount > 0n ? O.seatWithdraw(pool, { wallet, portfolio: seat.portfolio, holds: book.legs.length > 0 && !help.claims, dest, mint: dex.quoteMint, vault: dex.vault, tokenProgram: TOKEN_PROGRAM_ID, amount }) : []),
      ...(closes ? [O.closeSeat(pool, { wallet, portfolio: seat.portfolio })] : []),
    ],
  };
}

/** The limit of an asked close where the page has shown none: from the market's own price and the feed's, of now. The program takes a wish without a limit and then fills it at ANY price, so none leaves here without one */
async function limitNow(a: Base, account: PublicKey): Promise<bigint> {
  const proof = await orUndefined(feedProofOf(a.ctx, a.pool.market, a.pool), ANSWER_MS), [pi, mi, fi] = await a.ctx.conn.getMultipleAccountsInfo([account, a.pool.market, ...(proof ? [proof.feed] : [])], "confirmed");
  const leg = pi && parsePortfolio(Buffer.from(pi.data)).legs.find((x) => x.market.equals(a.pool.market) && x.rawBasis > 0n), feed = fi?.data.length === companions.pushFeed.FEED_SIZE ? companions.pushFeed.parseFeed(Buffer.from(fi.data)) : null;
  if (pi && !leg) throw new Error("You have no position here.");
  const worst = leg && mi ? askWorst([parseMarket(Buffer.from(mi.data)).markPrice, feed?.price], leg.side !== SIDE.LONG) : null;
  if (worst === null) throw new Error("This market's price could not be read. Nothing was sent. Try again in a moment.");
  return worst;
}
/** The market's other accounts, for whoever fills this close: with them in the same transaction nobody has to look for them in a list (the poster of wishes in percolator-oracle-keeper). The program reads three accounts and leaves the rest alone, so without them the close is the same, and it never waits longer than this for them */
const NAMED_MS = 1_000;
async function alsoNamed(a: Base, account: PublicKey): Promise<{ pubkey: PublicKey; isSigner: false; isWritable: false }[]> {
  const late = new Promise<undefined>((done) => { setTimeout(() => done(undefined), NAMED_MS); });
  const proof = await Promise.race([feedProofOf(a.ctx, a.pool.market, a.pool).catch(() => undefined), late]);
  return proof?.relayCfg && proof.feed ? [a.pool.market, a.pool.lpPortfolio, account, proof.relayCfg, proof.feed].map((pubkey) => ({ pubkey, isSigner: false as const, isWritable: false as const })) : [];
}
/** The wish to close, on the chain. `worst`: the limit the page has shown. One that ran out is taken back in the same transaction. While the pool closes the position: the same wish beside that, for all of it. */
export async function planAskClose(a: Base & { worst?: bigint }): Promise<EnginePlan> {
  const { address, seat } = await mustSeat(a), now = seat.asked ? BigInt(await a.ctx.conn.getSlot("confirmed")) : 0n, over = seat.asked && askOver(seat, now), all = !over && mayAll(seat, now);
  if (seat.asked && !over && !all) throw new Error(ownWish(seat) ? "You asked for a close already." : FORCED);
  const first = over ? await dropWhenDue(a, address, seat) : null, [worst, named] = await Promise.all([a.worst && a.worst > 0n ? a.worst : limitNow(a, seat.portfolio), alsoNamed(a, seat.portfolio)]), ask = O.askClose(a.pool, { seat: address, signer: a.wallet, qty: O.ALL, worst });
  ask.keys.push(...named); return { label: "ask for a close", signers: [], instructions: [...(first ? [first] : []), ask] };
}
export async function planDropClose(a: Base): Promise<EnginePlan> {
  const { address, seat } = await mustSeat(a);
  if (!seat.asked) throw new Error("There is no close to cancel: it has been filled or cancelled.");
  return { label: "cancel the close", signers: [], instructions: [await dropWhenDue(a, address, seat)] };
}
/** Core closes nobody while the market owes them a gain (108). Then those who owe it are refreshed first. null: nothing is owed */
async function losersFirst(ctx: AddonsContext, pool: O.Pool, account: PublicKey): Promise<PublicKey[] | null> {
  const s = await ctx.lean.client.snapshot([account]); if (!unpaid(s.portfolio(account), s.markets, s.slot)) return null;
  return ((await releaseGain(ctx, pool, account, s.portfolio(account), s.markets, s.slot, 4))?.who ?? []).filter((k) => !k.equals(pool.lpPortfolio)).slice(0, 3); // the close brings the pool up to date in any case
}
/** Fills the asked close at the price the market's own feed agreed on after it. Anybody may send it; the keeper does. Where no keeper looks after the market any more, its own price is too old for Core (106): then the price update goes first. Only then, since the relay refuses it (300) on a feed that is old for it and still young enough for the close. */
export async function planSettleClose(a: Base): Promise<EnginePlan> {
  const { ctx, pool } = a, { address, seat } = await mustSeat(a);
  if (!seat.asked) throw new Error("There is no close to finish: it has been filled or cancelled.");
  const proof = await feedProofOf(ctx, pool.market, pool);
  if (!proof) throw new Error("This market's price source could not be read. Try again in a moment.");
  const [{ value: infos, context }, old] = await Promise.all([ctx.conn.getMultipleAccountsInfoAndContext([seat.portfolio, pool.lpPortfolio, proof.feed, pool.market], "confirmed"), oldPrice(ctx, pool.market)]);
  // a token's feed: the owner's wish is filled by a price made PUSH_DELAY slots after it and at most PUSH_AGE old, the pool's own close at once by any price that is not older than PUSH_LIFE (c38). Without one the wallet is not asked to sign what would be refused
  const feed = infos[2]?.data.length === companions.pushFeed.FEED_SIZE ? companions.pushFeed.parseFeed(Buffer.from(infos[2].data)) : null, { PUSH_DELAY, PUSH_AGE, PUSH_LIFE } = companions.poolOrders;
  const slot = BigInt(context.slot), forPool = poolAlive(seat, slot), late = !!feed && feed.publishSlot + (forPool ? PUSH_LIFE : PUSH_AGE) < slot;
  if (feed && askOver(seat, slot)) throw new Error(NOT_IN_TIME);
  if (feed && (late || (!forPool && feed.publishSlot < seat.ownSlot + PUSH_DELAY))) throw new Error(NO_NEW_PRICE);
  // at a price that is young, an account that owes more than it has is refused (107), and that is not the pool's lack of money: it is closed by the keepers, who need nothing from its owner
  const own = !old && infos[0] && infos[3] ? simulateRefresh(parsePortfolio(Buffer.from(infos[0].data)), new Map([[pool.market.toBase58(), parseMarket(Buffer.from(infos[3].data))]]), BigInt(context.slot)) : null;
  if (own && !own.ok && own.code === 107) throw new Error(OWES_MORE);
  const fresh = [seat.portfolio, pool.lpPortfolio].filter((_, i) => infos[i] && marketsOf(parsePortfolio(Buffer.from(infos[i]!.data))).length > 0), first = await losersFirst(ctx, pool, seat.portfolio).catch(() => null); // help only: without it the program decides
  // the program fills at the worse of the feed's price and the market's own, and nobody moves that one while no keeper runs: then it is moved a step first, but only where the step is to the
  // trader's good (it goes towards `limPrice`, which follows the feed's price). What the relay would refuse is left out, and so is the step while the pool's own close stands: that one is the pool's, and its price is not moved to the trader's side
  const mark = infos[3] ? parseMarket(Buffer.from(infos[3].data)).markPrice : 0n, leg = infos[0] ? parsePortfolio(Buffer.from(infos[0].data)).legs.find((x) => x.market.equals(pool.market)) : undefined, long = leg?.side === SIDE.LONG;
  const helps = !!feed && !!leg && [feed.price, feed.limPrice].every((x) => (long ? x > mark : x < mark));
  const step = !old && helps && !forPool && (first?.length ?? 0) < 2 && (await wouldLand(ctx, a.wallet, proof.crank).catch(() => false));
  return { label: "finish the close", signers: [], instructions: [...(old || step ? proof.crank : []), ...(first ? [...first, ...fresh.reverse()] : fresh).map((k) => O.fresh(pool, k)), O.settleClose(pool, { seat: address, portfolio: seat.portfolio, relayCfg: proof.relayCfg, price: proof.feed })] };
}
/** A position that no order can end (way-out.ts "clear"): Core's own clearing does. It never ends a market */
export async function planClear(a: Base): Promise<EnginePlan> {
  const { seat } = await mustSeat(a), p = await planRcExit(a.ctx, { owner: a.wallet, account: seat.portfolio, cfgAddress: a.pool.cfg });
  return { ...p, label: "clear the position away" };
}
/** Would the chain take these steps as they are, unsigned? */
async function wouldLand(ctx: AddonsContext, wallet: PublicKey, instructions: TransactionInstruction[]): Promise<boolean> {
  const tx = new Transaction().add(ComputeBudgetProgram.requestHeapFrame({ bytes: 131_072 }), ComputeBudgetProgram.setComputeUnitLimit({ units: ENGINE_TX_COMPUTE_UNITS }), ...instructions); tx.feePayer = wallet; tx.recentBlockhash = PublicKey.default.toBase58();
  return !(await ctx.conn.simulateTransaction(new VersionedTransaction(tx.compileMessage()), { replaceRecentBlockhash: true, sigVerify: false, commitment: "confirmed" })).value.err;
}
/** Would the market take a price now? Asked of the chain with the price update that anybody may send, unsigned. A relay that holds an update back answers without an error, so what counts is whether the market's own price is newer after it */
async function priceComes(ctx: AddonsContext, market: PublicKey, wallet: PublicKey, pool?: O.Pool): Promise<boolean> {
  const proof = await feedProofOf(ctx, market, pool); if (!proof) return false;
  const { instructions } = await planCrankRelay(ctx, { cfg: proof.relayCfg }), before = await ctx.conn.getAccountInfo(market, "confirmed"), tx = new Transaction().add(...instructions);
  tx.feePayer = wallet; tx.recentBlockhash = PublicKey.default.toBase58();
  const { value } = await ctx.conn.simulateTransaction(new VersionedTransaction(tx.compileMessage()), { replaceRecentBlockhash: true, sigVerify: false, commitment: "confirmed", accounts: { encoding: "base64", addresses: [market.toBase58()] } });
  const after = value.accounts?.[0]?.data?.[0];
  return !value.err && !!before && !!after && parseMarket(Buffer.from(after, "base64")).lastOracleSlot > parseMarket(Buffer.from(before.data)).lastOracleSlot;
}
/**
 * "End the market and leave": nobody prices the market any more, so no close can fill. It ends for everybody, and the position goes at its last price. The only plan of this app that ends a
 * market (send.ts refuseEnd), and only for somebody whose money in it comes out no other way: with a position, with a gain that nobody can settle any more, with the liquidity (`planEndMarket`), or with an opening stake in its lock (`planStakeEnd`).
 * Core itself has to call the price too old, and no new one can be had: all of it asked at the press.
 */
export async function planEnd(a: Base): Promise<EnginePlan> {
  const { ctx } = a, { seat } = await mustSeat(a);
  return ending(ctx, a.pool, a.wallet, async () => {
    const s = await ctx.lean.client.snapshot([seat.portfolio]), book = s.portfolio(seat.portfolio);
    if (book.legs.some((l) => l.market.equals(a.pool.market) && l.rawBasis > 0n)) return { ...(await planRcExit(ctx, { owner: a.wallet, account: seat.portfolio, cfgAddress: a.pool.cfg, mayEnd: true })), label: "end the market and leave" };
    if (!(await gainStuck(ctx, a.pool, seat.portfolio, book, s.markets, s.slot, true))) throw new Error(GAIN_COMES);
    return null;
  });
}
/** The same for the owner of the liquidity: one trader who never comes back would keep all of it in for good. Always after a whole day without a price, and only while that is what holds it back: asked again at the press, of everybody in the market */
export async function planEndMarket(ctx: AddonsContext, a: { cfgAddress: PublicKey; wallet: PublicKey }): Promise<EnginePlan> {
  const cfg = parseOwnedRiskCfg(ctx, await ctx.conn.getAccountInfo(a.cfgAddress, "confirmed"), "risk cfg"), pool = poolOf(ctx, a.cfgAddress, cfg, cfg.marketId);
  return ending(ctx, pool, a.wallet, async (slots) => {
    if (slots <= endSlots()) throw new Error(noPriceYet(slotsToText(endSlots() + 1n - slots)));
    const by = wayOf(await readCrowd(ctx, pool), pool.lpPortfolio)?.by; if (by === "unread") throw new Error(UNREAD); if (by !== "end") throw new Error(NOT_NEEDED);
    return null;
  });
}
/**
 * The same for a creator whose opening stake is in its lock: without a notice for the pool it leaves only once the market is resolved, and a market that never opened, or whose price is gone, would never come to that by itself.
 * After a whole day without a price (a market that was never opened and has nobody in it: after its own limit, my-money.ts endAfter), and with somebody in it only if no price can come any more. With nobody in it the market is resolved with it; else the keeper does that once everyone is out.
 */
export async function planStakeEnd(ctx: AddonsContext, a: { market: PublicKey; wallet: PublicKey }): Promise<EnginePlan> {
  const { percolator } = ctx.lean.deployment.programs, { market, wallet } = a, program = ctx.dep.openingStake?.program, at = program && stakeLockOf(program, market, wallet);
  const risk = ctx.dep.risk?.program, cfgAt = risk && companions.riskController.deriveRiskCfg(risk, market, wallet)[0];
  const [[mi, li, ci], slot] = await Promise.all([ctx.conn.getMultipleAccountsInfo([market, ...(at ? [at, ...(cfgAt ? [cfgAt] : [])] : [])], "confirmed"), ctx.conn.getSlot("confirmed")]), m = mi?.data.length ? parseMarket(Buffer.from(mi.data)) : null;
  if (!m || !at || !readLock(ctx, at, li)) throw new Error("You have no locked stake in this market. Nothing was sent."); if (m.status >= STATUS.RESOLVED) throw new Error("This market has ended. Your stake can leave now.");
  // the shorter wait is for a market that was never opened: asked of its settings and of its vault's account, as the row asks (lock.ts)
  const empty = nobodyIn(m), vault = !!risk && empty && !hasPool(ci ?? null, risk) ? await hasVault(ctx, risk, market, wallet) : true, sure = vault === false;
  const what = stakeEnd(m, BigInt(slot), sure), settle = resolveMarket(percolator, { market });
  if (what === "settle") return { label: "settle the market", signers: [], instructions: [settle] };
  // it may be one that the shorter wait is for, and that could not be asked: then it is not said that a price can come
  if (what !== "end" && vault === null && stakeEnd(m, BigInt(slot), true) === "end") throw new Error(NOT_CHECKED);
  if (what !== "end") throw new Error(m.status === STATUS.ACTIVE ? STILL_PRICED : "This market is ending. Your stake can leave once everyone in it is settled.");
  const p = await ending(ctx, { market }, wallet, async () => null, { empty, back: STILL_PRICED }); return empty ? { ...p, instructions: [...p.instructions, settle] } : p;
}
const STILL_PRICED = "This market can still get a price, so it was not ended and nothing was sent.", NOT_CHECKED = "Whether this market was ever opened could not be checked just now, so it was not ended and nothing was sent. Press again in a minute.";
/** would `planStakeEnd` be refused now because a price can still come, or ("unread") because it could not be checked whether the market was opened? The page asks it before it offers the press */
export async function stakeEndStillPriced(ctx: AddonsContext, a: { market: PublicKey; wallet: PublicKey }): Promise<boolean | "unread"> {
  try { await planStakeEnd(ctx, a); return false; } catch (e) { if (e instanceof Error && e.message === STILL_PRICED) return true; if (e instanceof Error && e.message === NOT_CHECKED) return "unread"; throw e; }
}
/** `leaves`: the steps that end the market and take a position out with it; null = it only ends. `slots`: the age of its price. `empty`: nobody is in it, so whether a price could still come changes nothing for anybody; `back`: what is said when one can */
async function ending(ctx: AddonsContext, pool: O.Pool | { market: PublicKey }, wallet: PublicKey, leaves: (slots: bigint) => Promise<EnginePlan | null>, o: { empty?: boolean; back?: string } = {}): Promise<EnginePlan> {
  const { market } = pool, old = await oldPrice(ctx, market); if (!old || (!o.empty && await priceComes(ctx, market, wallet, "cfg" in pool ? pool : undefined))) throw new Error(o.back ?? PRICE_IS_BACK);
  const p = await leaves(old.slots) ?? { label: "end the market", signers: [], instructions: [startWindDown(ctx.lean.deployment.programs.percolator, { market })] };
  return { ...p, ends: endPress(market) };
}
/** the transaction of each step that way-out.ts offers */
export const planOf: Record<Step, (a: Base) => Promise<EnginePlan>> = {
  close: planAskClose, again: planAskClose, all: planAskClose, finish: planSettleClose, cancel: planDropClose, clear: planClear, end: planEnd, take: planLeave, part: planLeave,
};
export type FeedProof = companions.riskController.FeedProof;
