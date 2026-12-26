/**
 * Next.js Instrumentation. Sentry runs ONLY in the Node runtime.
 *
 * History: an earlier version imported @sentry/nextjs's edge build here and it got
 * co-bundled into the Edge middleware chunk; Vercel's deploy-time Edge validator rejected it
 * ("The Edge Function 'middleware' is referencing unsupported modules"). So:
 *  - nothing from @sentry is imported statically in this file;
 *  - the only path to it is `import("./lib/obs/sentry-server")` behind a literal
 *    `process.env.NEXT_RUNTIME === "nodejs"` check, which Next replaces at compile time so the
 *    Edge build drops the branch;
 *  - no sentry.edge.config, no withSentryConfig (next.config.ts).
 * Browser errors are handled by instrumentation-client.ts. With no SENTRY_DSN this is inert.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.SENTRY_DSN) {
    const { initServerSentry } = await import("./lib/obs/sentry-server");
    initServerSentry();
  }
}

export async function onRequestError(
  err: unknown,
  request: { path: string; method: string; headers: Record<string, string | string[] | undefined> },
  context: { routerKind: string; routePath: string; routeType: string; renderSource?: string; revalidateReason?: string; renderType?: string },
): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.LEAN_ERROR_FALLBACK === "1") {
    const { noteServer } = await import("./lib/obs/report/server");
    const visit = request.headers["x-visit"];
    noteServer({ route: context.routePath || request.path, status: 500, msg: `threw: ${(err as Error)?.message ?? err}`, visit: typeof visit === "string" ? visit : null });
  }
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.SENTRY_DSN) {
    const { captureRequestError } = await import("./lib/obs/sentry-server");
    captureRequestError(err, request as never, context as never);
  }
}
