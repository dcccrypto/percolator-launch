/** The wallet's seats: one for each pool, each with its own collateral and at most one position. */
import type { PublicKey } from "@solana/web3.js";
import { companions, parseMarket, parsePortfolio, type Market, type Portfolio } from "@percolator/lean";
import type { AddonsContext } from "../context";
import type { EngineAccount } from "../../types";
import { SEAT_SIZE, deriveSeat, mayTrade, parseSeat, type Pool, type Seat } from "./orders";

const RC = companions.riskController;
type RiskCfg = companions.riskController.RiskCfg;
export interface SeatView {
  address: PublicKey; seat: Seat; account: EngineAccount;
  /** ms, when this read was started: of two reads with one order number the later one counts (live.ts) */ at?: number;
  /** what `account` was worked out from */ core?: { portfolio: Portfolio; /** the market's address and state */ key: PublicKey; market: Market; slot: bigint };
  /** worked out from a fill (after-fill.ts); the chain's own state has not been read yet */ ahead?: true;
}

/** the version of a pool that trades only through signed orders; the program refuses any other way in (1040) */
export const ORDERS_VERSION = 8;
export const bySeat = (c: Pick<RiskCfg, "version">): boolean => c.version === ORDERS_VERSION;

/** the pool behind a risk config that was read and checked */
export function poolOf(ctx: AddonsContext, address: PublicKey, cfg: RiskCfg): Pool {
  const program = ctx.dep.risk!.program, percolator = ctx.lean.deployment.programs.percolator, dex = ctx.lean.deployment.dex;
  RC.assertCfgBound(cfg, { percolator, dex, market: cfg.market });
  return { program, cfg: address, percolator, dex, market: cfg.market, lpPortfolio: cfg.lpPortfolio, rcPda: RC.deriveRcPda(program, address)[0] };
}
export async function readPool(ctx: AddonsContext, address: PublicKey): Promise<{ pool: Pool; cfg: RiskCfg }> {
  const i = await ctx.conn.getAccountInfo(address, "confirmed");
  if (!i || !i.owner.equals(ctx.dep.risk!.program)) throw new Error("This market has no pool yet.");
  const cfg = RC.parseRiskCfg(Buffer.from(i.data));
  return { cfg, pool: poolOf(ctx, address, cfg) };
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
export async function readSeatView(ctx: AddonsContext, p: Pool, wallet: PublicKey): Promise<SeatView | null> {
  const at = Date.now(), [address] = deriveSeat(p.program, p.cfg, wallet), id = address.toBase58(), core = ctx.lean.deployment.programs.percolator;
  const ask = (pf: PublicKey | undefined) => ctx.conn.getMultipleAccountsInfoAndContext([address, p.market, ...(pf ? [pf] : [])], "confirmed");
  let known = portfolios.get(id), r = await ask(known);
  let seat = seatIn(p, wallet, address, r.value[0]);
  if (!seat) return null;
  if (!known?.equals(seat.portfolio)) { known = seat.portfolio; r = await ask(known); seat = seatIn(p, wallet, address, r.value[0]) ?? seat; }
  const [, mi, pi] = r.value;
  if (!mi || !pi || !mi.owner.equals(core) || !pi.owner.equals(core) || !seat.portfolio.equals(known)) throw new Error(UNREAD);
  const portfolio = parsePortfolio(Buffer.from(pi.data)), market = parseMarket(Buffer.from(mi.data)), slot = BigInt(r.context.slot);
  if (!portfolio.owner.equals(address)) throw new Error(UNREAD);
  portfolios.set(id, known);
  return { address, seat, at, core: { portfolio, key: p.market, market, slot }, account: ctx.lean.accountOf(known, portfolio, new Map([[p.market.toBase58(), market]]), slot) };
}
const UNREAD = "Your account in this market could not be read. Try again in a moment.";
/** the wallet's seats in all of these pools, by risk config */
export async function readSeats(ctx: AddonsContext, pools: readonly PublicKey[], wallet: PublicKey): Promise<Map<string, SeatView>> {
  const out = new Map<string, SeatView>(), at_ = Date.now(), program = ctx.dep.risk!.program, at = pools.map((cfg) => ({ cfg, address: deriveSeat(program, cfg, wallet)[0] }));
  for (let i = 0; i < at.length; i += 100) {
    const part = at.slice(i, i + 100), infos = await ctx.conn.getMultipleAccountsInfo(part.map((x) => x.address), "confirmed");
    await Promise.all(part.map(async ({ cfg, address }, k) => {
      const seat = seatIn({ program, cfg }, wallet, address, infos[k]); if (!seat) return;
      const account = await ctx.lean.getAccount(seat.portfolio);
      if (!account || !account.owner.equals(address)) throw new Error("seat: portfolio");
      out.set(cfg.toBase58(), { address, seat, account, at: at_ });
    }));
  }
  return out;
}
/** the key of this browser may trade for the seat, and still for more than an hour */
export const keyWorks = (s: Seat, key: PublicKey | null | undefined, slot: bigint): boolean => !!key && mayTrade(s, key, slot + 9_000n);
