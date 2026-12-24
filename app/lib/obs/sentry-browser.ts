/**
 * The browser's Sentry SDK, loaded after the page instead of in every route's first load (about 48 KB compressed).
 * instrumentation-client.ts keeps the errors thrown before it arrives and hands them over; a caught error reported here loads it at once.
 */
import { buildSentryOptions, scrubEvent } from "./scrub";

type Sentry = typeof import("@sentry/nextjs");
let pending: Promise<Sentry> | null = null;
let loaded: Sentry | null = null;

export const sentryOptions = buildSentryOptions({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  obsEnv: process.env.NEXT_PUBLIC_OBS_ENV,
  network: process.env.NEXT_PUBLIC_DEFAULT_NETWORK,
  release: process.env.NEXT_PUBLIC_SENTRY_RELEASE,
});

export function loadSentry(): Promise<Sentry> {
  return (pending ??= import("@sentry/nextjs").then((s) => {
    if (sentryOptions && typeof window !== "undefined") {
      s.init({ ...sentryOptions, beforeSend: (event) => scrubEvent(event), beforeSendTransaction: (event) => scrubEvent(event) });
    }
    return (loaded = s);
  }, (e) => { pending = null; throw e; }));
}

/** the SDK if it is already here (for hooks that must not wait) */
export const loadedSentry = (): Sentry | null => loaded;

export function captureException(...args: Parameters<Sentry["captureException"]>): void {
  loadSentry().then((s) => s.captureException(...args)).catch(() => {});
}
