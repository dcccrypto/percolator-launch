/**
 * Sentry in the browser without Sentry in the first scripts (it was a fifth of them). The names the app calls are here from the start; the library itself is fetched when the page's own part stands
 * (lib/quiet.ts), or at once when something goes wrong. What happens before it is there is kept and handed over, page errors that nobody caught too. With no DSN in the build nothing is kept or fetched.
 */
import { whenQuiet } from "@/lib/quiet";
import { buildSentryOptions, scrubEvent } from "./scrub";

type Sentry = typeof import("@sentry/nextjs");
type Hint = Parameters<Sentry["captureException"]>[1];
/** more than this before the library is there says nothing new */
const MOST = 20;
const options = () => buildSentryOptions({
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  obsEnv: process.env.NEXT_PUBLIC_OBS_ENV,
  network: process.env.NEXT_PUBLIC_DEFAULT_NETWORK,
  release: process.env.NEXT_PUBLIC_SENTRY_RELEASE,
});
let here: Sentry | null = null, coming: Promise<void> | null = null, waiting: ((s: Sentry) => void)[] = [], unhook = () => {};

/** `import()` by its own name, so that a test can put another in its place */
export const source = { load: (): Promise<Sentry> => import("@sentry/nextjs") };
function fetchNow(): void {
  const opts = options();
  if (here || coming || !opts) return;
  coming = source.load().then((s) => {
    // its own listeners take over from ours in the same step: an error is reported once
    s.init({ ...opts, beforeSend: (event) => scrubEvent(event), beforeSendTransaction: (event) => scrubEvent(event) });
    unhook(); here = s;
    for (const f of waiting.splice(0)) f(s);
  }).catch(() => { coming = null; }); // not loaded (offline, blocked): asked again with the next error
}
const say = (f: (s: Sentry) => void, now: boolean): void => {
  if (here) return f(here);
  if (!options()) return;
  if (waiting.length < MOST) waiting.push(f);
  if (now) fetchNow();
};

export const captureException = (e: unknown, hint?: Hint): void => say((s) => { s.captureException(e, hint); }, true);
export const setUser = (user: Parameters<Sentry["setUser"]>[0]): void => say((s) => s.setUser(user), false);
export const onRouterTransitionStart = (...a: Parameters<Sentry["captureRouterTransitionStart"]>): void => { if (here) here.captureRouterTransitionStart(...a); };

/** once, from instrumentation-client.ts, before anything of the app runs */
export function startSentry(): void {
  if (!options() || typeof window === "undefined") return;
  const unhandled = { mechanism: { handled: false } } as Hint;
  const error = (e: ErrorEvent) => captureException(e.error ?? new Error(e.message), unhandled), rejection = (e: PromiseRejectionEvent) => captureException(e.reason, unhandled);
  window.addEventListener("error", error); window.addEventListener("unhandledrejection", rejection);
  unhook = () => { window.removeEventListener("error", error); window.removeEventListener("unhandledrejection", rejection); };
  whenQuiet(fetchNow);
}
export const __resetSentryLaterForTest = (): void => { unhook(); here = null; coming = null; waiting = []; };
