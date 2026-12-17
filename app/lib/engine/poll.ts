/** One slow poll for every reader on /lean: an idle page must stay far below the /api/rpc proxy's 600 requests/min per IP. SWR skips ticks while the tab is hidden; showing it reads at once. User actions refresh right away (mutate), so a slow tick never delays what the user just did. */
export const LEAN_POLL_MS = 15_000;
export const LEAN_POLL_OPTS = { refreshInterval: LEAN_POLL_MS, revalidateOnFocus: true, focusThrottleInterval: 5_000, refreshWhenHidden: false } as const;
