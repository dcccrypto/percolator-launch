/** Browser half of the Sentry fallback (see client-error.ts). Inert unless NEXT_PUBLIC_LEAN_ERROR_FALLBACK=1 at build time. */
import { cleanReport, makeBrowserLimiter, toReport, type ClientErrorKind, MAX_REPORT_BODY } from "./client-error";

const on = () => process.env.NEXT_PUBLIC_LEAN_ERROR_FALLBACK === "1";
const allow = makeBrowserLimiter();
const release = process.env.NEXT_PUBLIC_SENTRY_RELEASE ?? "";

/** send one error (already thrown): never throws, never blocks, drops it when over the limit or when it is noise */
export function reportClientError(e: unknown, kind: ClientErrorKind = "error"): void {
  try {
    if (!on() || typeof window === "undefined") return;
    const rep = cleanReport(toReport(e, kind, window.location.pathname));
    if (!rep || !allow(rep)) return;
    const body = JSON.stringify({ ...rep, release }).slice(0, MAX_REPORT_BODY);
    if (body.length >= MAX_REPORT_BODY) return; // cut JSON would be unparseable: drop
    void fetch("/api/lean/client-error", { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(() => {});
  } catch { /* reporting must never break the app */ }
}

export function installClientErrorReporter(): void {
  if (!on() || typeof window === "undefined") return;
  window.addEventListener("error", (ev) => reportClientError(ev.error ?? ev.message, "error"));
  window.addEventListener("unhandledrejection", (ev) => reportClientError(ev.reason, "rejection"));
}
