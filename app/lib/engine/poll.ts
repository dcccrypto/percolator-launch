/**
 * One slow poll for every reader on /lean: an idle page must stay far below the /api/rpc proxy's 600 requests/min per IP (and a free devnet RPC).
 * SWR skips ticks while the tab is hidden; showing it reads at once. User actions refresh right away (mutate), so a slow tick never delays what the user just did.
 * Prices, positions and limits: 20 s. Things that change on a human timescale (the market list, feed marks, stake, LP vault): 60 s.
 */
export const LEAN_POLL_MS = 20_000;
export const LEAN_SLOW_POLL_MS = 60_000;
const base = { revalidateOnFocus: true, focusThrottleInterval: 5_000, refreshWhenHidden: false } as const;
export const LEAN_POLL_OPTS = { ...base, refreshInterval: LEAN_POLL_MS } as const;
export const LEAN_SLOW_POLL_OPTS = { ...base, refreshInterval: LEAN_SLOW_POLL_MS } as const;
