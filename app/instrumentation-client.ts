// Browser Sentry init (Next 15.3+ client instrumentation: client bundle only, never Edge).
// Inert unless NEXT_PUBLIC_SENTRY_DSN is set at build time. Errors only: no replay, no profiling.
// The library is not in the first scripts: lib/obs/sentry-later.ts keeps what happens and hands it over.
import { onRouterTransitionStart, startSentry } from "./lib/obs/sentry-later";
import { installClientErrorReporter } from "./lib/obs/client-error-browser";

startSentry();

// Fallback while Sentry refuses events (free quota used up): our own server log. Inert unless NEXT_PUBLIC_LEAN_ERROR_FALLBACK=1 at build time.
installClientErrorReporter();

export { onRouterTransitionStart };
