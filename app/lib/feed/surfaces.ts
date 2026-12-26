/**
 * Which pages let somebody type an amount or press a button whose size or limit comes from a number the app already holds.
 * TICKET numbers (the market list an order is sized and priced from, the account and wallet balance a deposit, order or withdrawal is limited by) always keep their own read interval,
 * whatever the push feed says. Only a page listed here, where no amount is typed, may lean on the feed. A path that is not listed is a ticket page: forgetting to list one costs reads, never a stale order.
 */
export interface Surface { /** an order can be sized or priced from the market list here */ list: boolean; /** an amount here is limited by the account or the wallet balance */ account: boolean }
const TICKET: Surface = { list: true, account: true };
const DISPLAY: Surface = { list: false, account: false };
/**
 * the market list is only looked at, but the account or wallet balance limits an amount (portfolio: deposit and withdraw), must follow money that arrives by itself (faucet: deposits and
 * transfers are not in the feed), or stands next to a Close button (dashboard: its positions table)
 */
const LIST_DISPLAY: Surface = { list: false, account: true };
const RULES: readonly [RegExp, Surface][] = [
  [/^\/$/, DISPLAY], [/^\/(markets|leaderboard|developers)$/, DISPLAY], [/^\/analytics(\/[^/]+)?$/, DISPLAY], [/^\/trader\/[^/]+$/, DISPLAY],
  [/^\/(portfolio|wallet|faucet|dashboard)$/, LIST_DISPLAY],
];
export function surfaceOf(path: string | null | undefined): Surface {
  if (!path) return TICKET;
  const p = path.length > 1 ? path.replace(/\/+$/, "") : path;
  return RULES.find(([re]) => re.test(p))?.[1] ?? TICKET;
}
