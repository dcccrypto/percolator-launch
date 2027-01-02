/** What a launch takes in SOL, worked out from what its transactions make (plans.ts, views/enable.ts planOpen). The page says it at each step and the press checks it before anything is paid: one count for both. */
import { INS_POOL_SIZE, MARKET_SIZE, MODULE_INS_RECEIPT_SIZE, PORTFOLIO_SIZE, companions } from "@percolator/lean";
import type { Connection } from "@solana/web3.js";
import { RENT_PER_BYTE } from "@/lib/rent";
import { rentFor } from "../../rent";
import { LOCK_SIZE } from "../launcher/lock";
import type { TokenLaunchStage } from "./state";

const { launcher: L, feedRelay: F, riskController: RC } = companions;
/** the accounts of each step, in bytes, and how many signatures it carries */
const MAKES = {
  accounts: { sizes: [L.MARKET_RECORD_SIZE, MARKET_SIZE, MODULE_INS_RECEIPT_SIZE], signatures: 4 }, market: { sizes: [INS_POOL_SIZE], signatures: 4 },
  price: { sizes: [F.RELAY_CFG_SIZE], signatures: 2 }, open: { sizes: [RC.RC_CFG_SIZE, PORTFOLIO_SIZE], signatures: 2 },
};
const EMPTY_ACCOUNT = 128, SIGNATURE_LAMPORTS = 5_000;
/** for the priority fee of one transaction: twice what it costs at the usual price and the highest limit, and enough for the highest price at a usual limit (lib/tx.ts) */
const PRIORITY_LAMPORTS = 200_000;
export interface LaunchSol { /** the market's empty accounts, and the market with its insurance fund */ market: number; price: number; open: number; /** all that is still to come, with what a wallet has to keep to exist, and the fee of the payment for the price feed (its rent comes on top) */ needs: number }
/** lamports, never less than what leaves the wallet. `from`: where the launch stands. `perByte`: what the network asks for a byte. `lock`: the stake goes into a lock (plans.ts), whose account is made or, in a launch that goes on, may still have to be */
export function launchSol(perByte = RENT_PER_BYTE, from: TokenLaunchStage = "none", lock = false): LaunchSol {
  const step = (k: keyof typeof MAKES): number => MAKES[k].sizes.reduce((n, bytes) => n + (bytes + EMPTY_ACCOUNT) * perByte, 0) + MAKES[k].signatures * SIGNATURE_LAMPORTS + PRIORITY_LAMPORTS;
  const made = from !== "none", there = from === "market" || from === "priced", market = there ? 0 : step("market") + (made ? 0 : step("accounts")) + (lock ? (LOCK_SIZE + EMPTY_ACCOUNT) * perByte + (made ? SIGNATURE_LAMPORTS + PRIORITY_LAMPORTS : 0) : 0), price = from === "priced" ? 0 : step("price"), open = step("open");
  return { market, price, open, needs: market + price + open + (from === "priced" ? 0 : SIGNATURE_LAMPORTS + PRIORITY_LAMPORTS) + EMPTY_ACCOUNT * perByte };
}
/** the network's own rate; the known one when it does not say, or cannot be asked */
export const rentPerByte = async (conn?: Partial<Pick<Connection, "getMinimumBalanceForRentExemption">>): Promise<number> =>
  (typeof conn?.getMinimumBalanceForRentExemption === "function" ? Math.ceil((await rentFor(conn as Connection, MARKET_SIZE)) / (MARKET_SIZE + EMPTY_ACCOUNT)) : RENT_PER_BYTE);
/** SOL as it is said before paying: rounded up, so it is never less than what is meant */
export const solUp = (lamports: number): string => `${(Math.ceil(lamports / 1e6) / 1e3).toFixed(3)} SOL`;
