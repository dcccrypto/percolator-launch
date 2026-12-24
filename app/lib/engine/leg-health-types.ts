/** Plain result types of lib/engine/leg-health.ts (no imports, so the engine-neutral view types can use them). */

export type LegStatus = "liquidatable" | "near" | "ok" | "unknown";

export interface LegHealth {
  legIndex: number;
  market: string;
  side: "long" | "short";
  /** money the test counts for this position (see `basis`), after a refresh. 0 when the account is broke */
  equity: bigint;
  /** what the test needs */
  maintenance: bigint;
  /** equity - maintenance  */
  surplus: bigint;
  /** somebody may take this position over, or close it, right now */
  liquidatable: boolean;
  /** the account owes more than it has */
  bankrupt: boolean;
  /** price of THIS market at which the leg becomes liquidatable, every other market where it is (quote atoms per unit). null: no price makes it liquidatable */
  liqPrice: bigint | null;
  /** distance from the mark to `liqPrice`, in bps of the mark (0 when liquidatable now; null without a price) */
  liqDistanceBps: bigint | null;
  status: LegStatus;
  /** what `equity` / `maintenance` measure: the whole account against the total margin, or this position against three fifths of its margin */
  basis?: "account" | "position";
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
  /** legs that are liquidatable now, or near it, while the account figure reads fine there: the hedged-user trap, in the order of risk */
  hidden: LegHealth[];
}

