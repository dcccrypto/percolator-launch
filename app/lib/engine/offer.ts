/**
 * What the public app offers. On a deployment where anybody can launch a market on a token, the lists show those markets only: BTC, ETH and SOL trade better on a big exchange
 * and stay as test markets. A hidden market is not closed: its address still opens it, and whoever has a position, money in it, liquidity or a market of their own keeps seeing it.
 */
import type { MarketItem } from "./addons/views/read";

/** a build for testers shows every market */
export const SHOW_TEST_MARKETS = process.env.NEXT_PUBLIC_LEAN_TEST_MARKETS === "1";
export const isOffered = (it: Pick<MarketItem, "mint" | "position" | "held" | "seat">, a: { /** the deployment has token markets */ tokenMarkets: boolean; /** the wallet created it or its liquidity is in it */ own: boolean }): boolean =>
  SHOW_TEST_MARKETS || !a.tokenMarkets || !!it.mint || !!it.position || !!it.held || !!it.seat || a.own;
