// Node-runtime only. Loaded exclusively via a NEXT_RUNTIME === "nodejs" guarded dynamic
// import from instrumentation.ts so the Edge bundle can never reach @sentry/nextjs.
import * as Sentry from "@sentry/nextjs";
import { buildSentryOptions, scrubEvent } from "./scrub";

let started = false;

export function initServerSentry(): void {
  if (started) return;
  const opts = buildSentryOptions({
    dsn: process.env.SENTRY_DSN,
    obsEnv: process.env.OBS_ENV || process.env.NEXT_PUBLIC_OBS_ENV,
    network: process.env.NEXT_PUBLIC_DEFAULT_NETWORK,
    release: process.env.NEXT_PUBLIC_SENTRY_RELEASE || process.env.VERCEL_GIT_COMMIT_SHA,
  });
  if (!opts) return; // no DSN: fully inert
  started = true;
  Sentry.init({
    ...opts,
    beforeSend: (event) => scrubEvent(event),
    beforeSendTransaction: (event) => scrubEvent(event),
  });
}

export const captureRequestError = Sentry.captureRequestError;
export { Sentry };
