/** What the browser gets for "@sentry/nextjs" on a build without a browser DSN (next.config.ts turbopack.resolveAlias): the calls this app makes, doing nothing, as they did. */
export const init = (_options?: unknown): void => {};
export const captureException = (_error?: unknown, _hint?: unknown): string => "";
export const captureMessage = (_message?: unknown, _hint?: unknown): string => "";
export const setUser = (_user?: unknown): void => {};
export const captureRouterTransitionStart = (_href?: unknown, _type?: unknown): void => {};
