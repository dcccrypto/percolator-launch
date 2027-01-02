/** The wallet's seats: one for each pool, each with its own collateral and at most one position. */
import type { PublicKey } from "@solana/web3.js";
import { companions, parseMarket, parsePortfolio, type Market, type Portfolio } from "@percolator/lean";
import type { AddonsContext } from "../context";
import type { EngineAccount } from "../../types";
import { heldOf } from "./entry";
import { gainStuck } from "../held";
import { SEAT_SIZE, deriveSeat, mayTrade, parseSeat, type Pool, type Seat } from "./orders";

const RC = companions.riskController;
type RiskCfg = companions.riskController.RiskCfg;
export interface SeatView {
  address: PublicKey; seat: Seat; account: EngineAccount;
  /** ms, when this read was started; `slot`: what the chain's answer is of. Of two reads with one order number the later one counts (live.ts) */ at?: number; slot?: bigint;
  /** what `account` was worked out from */ core?: { portfolio: Portfolio; /** the market's address and state */ key: PublicKey; market: Market; slot: bigint; /** the vault's account, of the same answer; the list does not read it */ lp?: Portfolio };
  /** a gain that only the end of the market can pay (held.ts gainStuck) */ stuck?: true;
  /** worked out from a fill (after-fill.ts); the chain's own state has not been read yet */ ahead?: true;
}

/**
 * The margin under which anybody may have a seat closed (RiskController `lineBps`, op 22). On a user's token it is a quarter of the way from the market's maintenance margin to its
 * opening margin: 12.5% with 10% and 20%. The SDK's `closeLine` for where only the margins are at hand; a row holds the two together.
 */
export const closeLine = (m: Pick<Market, "imBps" | "mmBps">, userToken: boolean): bigint => m.mmBps + (userToken && m.imBps > m.mmBps ? (m.imBps - m.mmBps) / 4n : 0n);
/** the account of a seat: like any other, but its liquidation price is where that line is */
export const seatAccount = (ctx: Pick<AddonsContext, "lean">, address: PublicKey, p: Portfolio, markets: ReadonlyMap<string, Market>, slot: bigint): EngineAccount => ctx.lean.accountOf(address, p, markets, slot, companions.poolOrders.closeLine);

/** the version of a pool that trades only through signed orders; the program refuses any other way in (1040) */
export const ORDERS_VERSION = 8;
export const bySeat = (c: Pick<RiskCfg, "version">): boolean => c.version === ORDERS_VERSION;

/** the pool behind a risk config that was read and checked */
export function poolOf(ctx: AddonsContext, address: PublicKey, cfg: RiskCfg, /** the number the market has now */ marketId: bigint): Pool {
  const program = ctx.dep.risk!.program, percolator = ctx.lean.deployment.programs.percolator, dex = ctx.lean.deployment.dex;
  RC.assertCfgBound(cfg, { percolator, dex, market: cfg.market, marketId });
  return { program, cfg: address, percolator, dex, market: cfg.market, lpPortfolio: cfg.lpPortfolio, rcPda: RC.deriveRcPda(program, address)[0] };
}
export async function readPool(ctx: AddonsContext, address: PublicKey): Promise<{ pool: Pool; cfg: RiskCfg }> {
  const i = await ctx.conn.getAccountInfo(address, "confirmed");
  if (!i || !i.owner.equals(ctx.dep.risk!.program)) throw new Error("This market has no vault yet.");
  const cfg = RC.parseRiskCfg(Buffer.from(i.data));
  // a closed market can be opened again at its address: the pool of the old one stays on the chain and is not used
  const m = await ctx.conn.getAccountInfo(cfg.market, "confirmed");
  if (!m || !m.owner.equals(ctx.lean.deployment.programs.percolator)) throw new Error("This market is closed.");
  return { cfg, pool: poolOf(ctx, address, cfg, parseMarket(Buffer.from(m.data)).marketId) };
}

/** an account somebody only prepared at a seat's address is no seat */
const seatIn = (p: Pick<Pool, "program" | "cfg">, wallet: PublicKey, address: PublicKey, i: { owner: PublicKey; data: Uint8Array } | null): Seat | null =>
  i && i.owner.equals(p.program) && i.data.length === SEAT_SIZE && i.data.some((b) => b !== 0) ? parseSeat(p as Pool, wallet, address, i) : null;

export async function readSeat(ctx: AddonsContext, p: Pool, wallet: PublicKey): Promise<{ address: PublicKey; seat: Seat | null }> {
  const [address] = deriveSeat(p.program, p.cfg, wallet);
  return { address, seat: seatIn(p, wallet, address, await ctx.conn.getAccountInfo(address, "confirmed")) };
}
/** a seat keeps its portfolio for life, so from the second time on one request reads everything, all of one slot */
const portfolios = new Map<string, PublicKey>();
/** the account that a transaction of this page has just made for that seat: then the first read asks for it too. A wrong one costs a second request, as none does: what counts is the seat's own word */
export const madePortfolio = (seat: PublicKey, portfolio: PublicKey): void => { portfolios.set(seat.toBase58(), portfolio); };
/** `from`: an answer from before this slot is an error (the app's RPC proxy repeats an answer for a second) */
export async function readSeatView(ctx: AddonsContext, p: Pool, wallet: PublicKey, from?: bigint, /** hears the pool of the same answer, also when the wallet has no seat yet */ onPool?: (r: PoolRead) => void): Promise<SeatView | null> {
  const at = Date.now(), [address] = deriveSeat(p.program, p.cfg, wallet), id = address.toBase58(), core = ctx.lean.deployment.programs.percolator;
  const ask = (pf: PublicKey | undefined) => ctx.conn.getMultipleAccountsInfoAndContext([address, p.market, p.cfg, p.lpPortfolio, ...(pf ? [pf] : [])], from ? { commitment: "confirmed", minContextSlot: Number(from) } : "confirmed");
  let known = portfolios.get(id), r = await ask(known);
  let seat = seatIn(p, wallet, address, r.value[0]);
  const tell = (market: Market, held: bigint, portfolio?: Portfolio) => onPool?.({ cfg: r.value[2] ?? null, lp: r.value[3] ?? null, market, slot: BigInt(r.context.slot), held, ...(portfolio ? { portfolio } : {}) });
  if (!seat) { const m = r.value[1]; if (m?.owner.equals(core)) tell(parseMarket(Buffer.from(m.data)), 0n); return null; }
  if (!known?.equals(seat.portfolio)) { known = seat.portfolio; r = await ask(known); seat = seatIn(p, wallet, address, r.value[0]) ?? seat; }
  const [, mi, , , pi] = r.value;
  if (!mi || !pi || !mi.owner.equals(core) || !pi.owner.equals(core) || !seat.portfolio.equals(known)) throw new Error(UNREAD);
  const portfolio = parsePortfolio(Buffer.from(pi.data)), market = parseMarket(Buffer.from(mi.data)), slot = BigInt(r.context.slot);
  if (!portfolio.owner.equals(address)) throw new Error(UNREAD);
  portfolios.set(id, known);
  const li = r.value[3]; let lp: Portfolio | undefined; try { lp = li?.owner.equals(core) ? parsePortfolio(Buffer.from(li.data)) : undefined; } catch { /* only what a close pays is not said without it */ }
  const account = seatAccount(ctx, known, portfolio, new Map([[p.market.toBase58(), market]]), slot), pos = account.positions[0];
  tell(market, !pos ? 0n : pos.side === "long" ? pos.size : -pos.size, portfolio);
  return { address, seat, at, slot, core: { portfolio, key: p.market, market, slot, ...(lp ? { lp } : {}) }, account, ...((await stuckNow(ctx, p, known, portfolio, market, slot)) ? { stuck: true as const } : {}) };
}
/** that look goes through every account at the pool, and a page reads its seat every few seconds: an answer is kept for about a minute, while the gain is the same */
const looked = new Map<string, { is: string; slot: bigint; stuck: boolean }>(), LOOK_AGAIN = 150n;
async function stuckNow(ctx: AddonsContext, p: Pool, account: PublicKey, book: Portfolio, market: Market, slot: bigint): Promise<boolean> {
  if (book.legs.every((l) => l.rawBasis > 0n || l.posPnl <= 0n)) return false;
  const k = account.toBase58(), is = `${market.status}:${market.lastOracleSlot}:${market.realizedPool}:${book.legs.map((l) => l.posPnl).join()}:${slot > market.lastOracleSlot + market.maxStaleness}`, was = looked.get(k);
  if (was && was.is === is && slot >= was.slot && slot < was.slot + LOOK_AGAIN) return was.stuck;
  const stuck = await gainStuck(ctx, p, account, book, new Map([[p.market.toBase58(), market]]), slot); looked.set(k, { is, slot, stuck }); return stuck;
}
export interface PoolRead { cfg: { owner: PublicKey; data: Uint8Array } | null; lp: { owner: PublicKey; data: Uint8Array } | null; market: Market; slot: bigint; held: bigint; /** the wallet's own account: a fill settles it before the vault's */ portfolio?: Portfolio }
const UNREAD = "Your account in this market could not be read. Try again in a moment.";
/** the wallet's seats in all of these pools, by risk config: two requests for up to 50 of them, however many markets there are */
export async function readSeats(ctx: AddonsContext, pools: readonly { cfg: PublicKey; market: PublicKey }[], wallet: PublicKey): Promise<Map<string, SeatView>> {
  const out = new Map<string, SeatView>(), at_ = Date.now(), program = ctx.dep.risk!.program, core = ctx.lean.deployment.programs.percolator, at = pools.map((p) => ({ ...p, address: deriveSeat(program, p.cfg, wallet)[0] }));
  const found: { cfg: PublicKey; market: PublicKey; address: PublicKey; seat: Seat }[] = [];
  for (let i = 0; i < at.length; i += 100) {
    const part = at.slice(i, i + 100), infos = await ctx.conn.getMultipleAccountsInfo(part.map((x) => x.address), "confirmed");
    part.forEach((p, k) => { const seat = seatIn({ program, cfg: p.cfg }, wallet, p.address, infos[k]); if (seat) found.push({ ...p, seat }); });
  }
  for (let i = 0; i < found.length; i += 50) {
    const part = found.slice(i, i + 50), r = await ctx.conn.getMultipleAccountsInfoAndContext(part.flatMap((p) => [p.seat.portfolio, p.market]), "confirmed"), slot = BigInt(r.context.slot);
    part.forEach(({ cfg, market, address, seat }, k) => {
      const [pi, mi] = [r.value[2 * k], r.value[2 * k + 1]];
      if (!pi || !pi.owner.equals(core)) throw new Error("seat: portfolio");
      const portfolio = parsePortfolio(Buffer.from(pi.data)), m = mi?.owner.equals(core) ? parseMarket(Buffer.from(mi.data)) : null;
      // a market that is gone has no positions left; an account that still names one could not be shown right
      if (!portfolio.owner.equals(address) || (!m && portfolio.legs.length)) throw new Error("seat: portfolio");
      out.set(cfg.toBase58(), { address, seat, account: seatAccount(ctx, seat.portfolio, portfolio, new Map(m ? [[market.toBase58(), m]] : []), slot), at: at_, slot, ...(m ? { core: { portfolio, key: market, market: m, slot } } : {}) });
    });
  }
  return out;
}
/** the seat after that transaction: its signed size, and whether a close is still asked for (the program can end one without a fill, or fill a part) */
export async function seatAfter(ctx: AddonsContext, p: Pool, wallet: PublicKey, signature: string): Promise<{ held: bigint; asked: boolean }> {
  let slot: number | undefined;
  for (let i = 0; i < 5 && !slot; i++) { if (i) await new Promise((r) => setTimeout(r, 400)); slot = await ctx.conn.getSignatureStatus(signature, { searchTransactionHistory: true }).then((r) => r.value?.slot, () => undefined); }
  // a node that does not know the transaction yet would show the seat from before it
  if (!slot) throw new Error(UNREAD);
  const v = await readSeatView(ctx, p, wallet, BigInt(slot)); return { held: v ? heldOf(v) : 0n, asked: !!v?.seat.asked };
}
/** the latest slot anything here knows of: a price server that has not answered yet says nothing about whether a key has run out, the read of the seat does */
export const slotOf = (v: Pick<SeatView, "slot" | "core">, servers: bigint | null | undefined): bigint => [v.slot, v.core?.slot, servers].reduce<bigint>((a, b) => (b && b > a ? b : a), 0n);
/** the key of this browser may trade for the seat, and still for more than an hour */
export const keyWorks = (s: Seat, key: PublicKey | null | undefined, slot: bigint): boolean => !!key && mayTrade(s, key, slot + 9_000n);
