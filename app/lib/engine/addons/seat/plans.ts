/** The transactions of a seat that the wallet signs: open and pay in, take out, and the close that works without price servers. Every plan reads the seat afresh, so a repeat never does a step twice. */
import { rentFor } from "../../rent";
import { Keypair, PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { PORTFOLIO_SIZE, companions, createProgramAccount, marketsOf, parsePortfolio } from "@percolator/lean";
import { TOKEN_PROGRAM_ID, createAssociatedTokenAccountIdempotentInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import type { AddonsContext } from "../context";
import type { EnginePlan } from "../../types";
import { LeanAdapter, memoryHints } from "../../lean";
import { feedProofOf, oldPrice, planRcExit, readLimitsInput } from "../views/rc";
import { freeOf } from "./free";
import * as O from "./orders";
import { keyWorks, readSeat, readSeatView } from "./read";
import { FORCED } from "./words";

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

/** The same programs seen from the dex a pool is in: a seat from before the markets moved to another dex is read, closed and paid out from its own vault. */
export function inDexOf(ctx: AddonsContext, dex: PublicKey): AddonsContext {
  const d = ctx.lean.deployment;
  return dex.equals(d.dex) ? ctx : { ...ctx, lean: new LeanAdapter(ctx.conn, { ...d, dex, markets: {} }, memoryHints()) };
}

/** Money out to the wallet. Without `amount`: all that is free; with nothing left behind the seat goes too and its rent comes back. */
export async function planLeave(a: Base & { amount?: bigint }): Promise<EnginePlan & { amount: bigint; closes: boolean }> {
  const { pool, wallet } = a, ctx = inDexOf(a.ctx, pool.dex), { seat } = await mustSeat(a), c = ctx.lean.client;
  const [free, book, dex] = await Promise.all([c.getWithdrawable(seat.portfolio), c.getPortfolio(seat.portfolio), c.getDex()]);
  if (!book) throw new Error("Your account in this market could not be read. Try again in a moment.");
  const open = book.legs.some((l) => l.rawBasis > 0n);
  // with a position the pool wants more left behind than Core does
  const [now, rules] = open ? await Promise.all([readSeatView(ctx, pool, wallet), readLimitsInput(ctx, pool.cfg, seat.portfolio)]) : [null, null];
  const most = now && rules ? freeOf(now.account, rules.input)! : free.amount, top = most < free.amount ? most : free.amount;
  const amount = a.amount ?? top, closes = a.amount === undefined && !open && !seat.asked;
  if (amount <= 0n && !closes) throw new Error("Nothing can be withdrawn right now: your money here is the margin of your position.");
  if (amount > top) throw new Error("That is more than you can take out right now.");
  const dest = getAssociatedTokenAddressSync(dex.quoteMint, wallet);
  return {
    label: "withdraw", signers: [], amount, closes,
    instructions: [
      createAssociatedTokenAccountIdempotentInstruction(wallet, dest, wallet, dex.quoteMint),
      ...(amount > 0n ? O.seatWithdraw(pool, { wallet, portfolio: seat.portfolio, holds: book.legs.length > 0, dest, mint: dex.quoteMint, vault: dex.vault, tokenProgram: TOKEN_PROGRAM_ID, amount }) : []),
      ...(closes ? [O.closeSeat(pool, { wallet, portfolio: seat.portfolio })] : []),
    ],
  };
}

/** no price is taken for a wish this old (PUSH_LIFE, one minute): it has to be asked again */
export const askOver = (s: Pick<O.Seat, "asked" | "askSlot">, slot: bigint | null | undefined): boolean => s.asked && !!slot && slot > s.askSlot + O.PUSH_LIFE;
/** The wish to close, on the chain. Without `worst`: at whatever the price is. One that ran out is taken back in the same transaction. */
export async function planAskClose(a: Base & { worst?: bigint }): Promise<EnginePlan> {
  const { address, seat } = await mustSeat(a), over = seat.asked && askOver(seat, BigInt(await a.ctx.conn.getSlot("confirmed")));
  if (seat.asked && !over) throw new Error(O.forced(seat) ? FORCED : "You asked for a close already.");
  return { label: "ask for a close", signers: [], instructions: [...(over ? [O.dropClose(a.pool, { seat: address, signer: a.wallet })] : []), O.askClose(a.pool, { seat: address, signer: a.wallet, qty: O.ALL, worst: a.worst })] };
}
export async function planDropClose(a: Base): Promise<EnginePlan> {
  const { address, seat } = await mustSeat(a);
  if (!seat.asked) throw new Error("There is no close to cancel: it has been filled or cancelled.");
  return { label: "cancel the close", signers: [], instructions: [O.dropClose(a.pool, { seat: address, signer: a.wallet })] };
}
/** Fills the asked close at the price the market's own feed agreed on after it. Anybody may send it; the keeper does. Where no keeper looks after the market any more, its own price is too old for Core (106): then the price update goes first. Only then, since the relay refuses it (300) on a feed that is old for it and still young enough for the close. */
export async function planSettleClose(a: Base): Promise<EnginePlan> {
  const { ctx, pool } = a, { address, seat } = await mustSeat(a);
  if (!seat.asked) throw new Error("There is no close to finish: it has been filled or cancelled.");
  const proof = await feedProofOf(ctx, pool.market);
  if (typeof proof !== "object") throw new Error("This market's price source could not be read. Try again in a moment.");
  const [infos, old] = await Promise.all([ctx.conn.getMultipleAccountsInfo([seat.portfolio, pool.lpPortfolio], "confirmed"), proof.crank ? oldPrice(ctx, pool.market) : null]);
  const fresh = [seat.portfolio, pool.lpPortfolio].filter((_, i) => infos[i] && marketsOf(parsePortfolio(Buffer.from(infos[i]!.data))).length > 0).map((k) => O.fresh(pool, k));
  return { label: "finish the close", signers: [], instructions: [...(proof.crank && old ? [proof.crank] : []), ...fresh, O.settleClose(pool, { seat: address, portfolio: seat.portfolio, relayCfg: proof.relayCfg, price: proof.feed })] };
}
/** A position that was cut down to nothing, when an account on the other side went broke with more than it had: no order can end it, neither a signed one nor an asked close (1023). Core's own clearing does. */
export const nothingLeft = (p: { closeSize?: bigint } | null | undefined): boolean => p?.closeSize === 0n;
export async function planClear(a: Base): Promise<EnginePlan> {
  const { seat } = await mustSeat(a), p = await planRcExit(inDexOf(a.ctx, a.pool.dex), { owner: a.wallet, account: seat.portfolio, cfgAddress: a.pool.cfg });
  return { ...p, label: "clear the position away" };
}
export type FeedProof = companions.riskController.FeedProof;
