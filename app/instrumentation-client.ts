// Browser Sentry init (Next 15.3+ client instrumentation: client bundle only, never Edge).
// Inert unless NEXT_PUBLIC_SENTRY_DSN is set at build time. Errors only: no replay, no profiling.
import * as Sentry from "@sentry/nextjs";
import { buildSentryOptions, scrubEvent } from "./lib/obs/scrub";
import { installClientErrorReporter } from "./lib/obs/client-error-browser";
import { countStep } from "./lib/obs/steps";

const opts = buildSentryOptions({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  obsEnv: process.env.NEXT_PUBLIC_OBS_ENV,
  network: process.env.NEXT_PUBLIC_DEFAULT_NETWORK,
  release: process.env.NEXT_PUBLIC_SENTRY_RELEASE,
});

if (opts) {
  Sentry.init({
    ...opts,
    beforeSend: (event) => scrubEvent(event),
    beforeSendTransaction: (event) => scrubEvent(event),
  });
}

// Fallback while Sentry refuses events (free quota used up): our own server log. Inert unless NEXT_PUBLIC_LEAN_ERROR_FALLBACK=1 at build time.
installClientErrorReporter();
// where visitors stop (lib/obs/steps.ts): the first step is that the app was opened
countStep("page");

export const onRouterTransitionStart = opts ? Sentry.captureRouterTransitionStart : () => {};
