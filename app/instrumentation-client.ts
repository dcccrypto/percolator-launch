// Browser Sentry init (Next 15.3+ client instrumentation: client bundle only, never Edge).
// Inert unless NEXT_PUBLIC_SENTRY_DSN is set at build time. Errors only: no replay, no profiling.
// The SDK is fetched once the page has loaded (lib/obs/sentry-browser.ts); errors thrown before that are kept and sent when it arrives.
import { loadSentry, loadedSentry, sentryOptions } from "./lib/obs/sentry-browser";
import { installClientErrorReporter } from "./lib/obs/client-error-browser";

if (sentryOptions && typeof window !== "undefined") {
  const early: unknown[] = [];
  const onError = (e: ErrorEvent) => { if (early.length < 20) early.push(e.error ?? e.message); };
  const onRejection = (e: PromiseRejectionEvent) => { if (early.length < 20) early.push(e.reason); };
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  const start = () => {
    loadSentry().then((s) => {
      // the SDK's own global handlers are on from here
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
      for (const e of early.splice(0)) s.captureException(e);
    }).catch(() => {});
  };
  const whenIdle = () => (typeof window.requestIdleCallback === "function" ? window.requestIdleCallback(start, { timeout: 4_000 }) : setTimeout(start, 1_500));
  if (document.readyState === "complete") whenIdle();
  else window.addEventListener("load", whenIdle, { once: true });
}

// Fallback while Sentry refuses events (free quota used up): our own server log. Inert unless NEXT_PUBLIC_LEAN_ERROR_FALLBACK=1 at build time.
installClientErrorReporter();

export const onRouterTransitionStart = (url: string, navigationType: "push" | "replace" | "traverse"): void => {
  loadedSentry()?.captureRouterTransitionStart(url, navigationType);
};
