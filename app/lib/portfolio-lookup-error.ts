// Split from owner-portfolio.ts; this module imports nothing.

/** Shown when the account lookup could not reach the network. Nothing was signed or sent. */
export const PORTFOLIO_LOOKUP_COPY =
  "We couldn't load your account on this market just now. Nothing was sent. Try again in a moment.";

export class PortfolioLookupError extends Error {
  readonly cause?: unknown;
  constructor(cause?: unknown) {
    super(PORTFOLIO_LOOKUP_COPY);
    this.name = "PortfolioLookupError";
    this.cause = cause;
  }
}

export function isPortfolioLookupError(e: unknown): e is PortfolioLookupError {
  return e instanceof PortfolioLookupError || (e instanceof Error && e.message === PORTFOLIO_LOOKUP_COPY);
}
