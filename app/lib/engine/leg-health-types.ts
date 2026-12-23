/** Plain result types of lib/engine/leg-health.ts (no imports, so the engine-neutral view types can use them). */

export type LegStatus = "liquidatable" | "near" | "ok" | "unknown";

export interface LegHealth {
  legIndex: number;
  market: string;
  side: "long" | "short";
  /** the leg's own equity as the program computes it: free capital + this leg's locked margin + this leg's PnL, after the other legs were refreshed. 0 when it is bankrupt */
  equity: bigint;
  /** the leg's maintenance margin at the mark */
  maintenance: bigint;
  /** equity - maintenance (negative: the program accepts a Liquidate now) */
  surplus: bigint;
  /** the program would accept a Liquidate on this leg right now (eq < mm, or bad debt) */
  liquidatable: boolean;
  /** the loss on this leg already exceeds everything it can pay (the market's buffer would be charged) */
  bankrupt: boolean;
  /** price of THIS market at which the leg becomes liquidatable, every other market where it is (quote atoms per unit). null: no price makes it liquidatable */
  liqPrice: bigint | null;
  /** the same, when every open market moves by the same percentage together (a hedge's other leg moves with it). null: never */
  liqPriceTogether: bigint | null;
  /** distance from the mark to `liqPrice`, in bps of the mark (0 when liquidatable now; null without a price) */
  liqDistanceBps: bigint | null;
  liqDistanceTogetherBps: bigint | null;
  status: LegStatus;
  /** portfolio-v1 only: what `equity` / `maintenance` measure: the whole account against the total margin, or this position against HALF its margin */
  basis?: "account" | "half";
  /** why `status` is unknown (a market is not loaded, resolved, the leg is dead): plain text */
  unknownReason?: string;
}

export interface AccountFigure {
  /** capital + locked margin + every leg's booked and unsettled PnL (what the app calls account equity) */
  equity: bigint;
  /** sum of the legs' maintenance margins (the program's cached total) */
  maintenance: bigint;
  /** equity >= maintenance: the account as a whole looks fine */
  looksFine: boolean;
}

export interface PortfolioHealth {
  account: AccountFigure;
  legs: LegHealth[];
  /** legs that are liquidatable now or near it while `account.looksFine`: the hedged-user trap, in the order of risk */
  hidden: LegHealth[];
}

