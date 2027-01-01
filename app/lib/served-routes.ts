/**
 * The addresses under /api that the one app on the new programs answers; middleware gives 410 for every other one. Nothing in our code or services was found calling the rest of app/app/api on this build.
 * A route added here later is 410 on this build until it is named, and __tests__/middleware-served-routes.test.ts fails until it is named in one of its two lists.
 * GET /api/markets stays for callers outside the app (lib/engine/lean-markets-api.ts).
 * LEAN_OLD_ROUTES=on stops the 410s (read by the deployment: a running one is not changed). The seven that pay or sign keep their own 404 line, lib/old-routes.ts.
 */
const SERVED: Readonly<Record<"GET" | "POST", readonly string[]>> = {
  GET: [
    "/api/chart/[mint]", "/api/health", "/api/incident", "/api/lean/candles/[symbol]", "/api/lean/day", "/api/lean/faucet", "/api/lean/feeds", "/api/lean/index-stats",
    "/api/lean/qualifying", "/api/lean/snapshot", "/api/lean/token-icon/[mint]", "/api/lean/tokens", "/api/live-config", "/api/live-price", "/api/markets",
  ],
  POST: ["/api/lean/client-error", "/api/lean/count", "/api/lean/faucet", "/api/lean/feedback", "/api/lean/feeds", "/api/rpc"],
};

const PART: Readonly<Record<string, string>> = { "[mint]": "[1-9A-HJ-NP-Za-km-z]{32,44}", "[symbol]": "[A-Za-z0-9]{1,12}" };
const shape = (route: string) => new RegExp(`^${route.replace(/\[\w+\]/g, (p) => PART[p])}/?$`);
const GET = SERVED.GET.map(shape), POST = SERVED.POST.map(shape);

/** Is it an address under /api, however it is written: a path has more than one spelling. Only a spelling that has the shape of a served address passes. */
function underApi(pathname: string): boolean {
  const plain = pathname.replace(/%([0-9a-f]{2})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))).replace(/[\\/]+/g, "/").toLowerCase();
  return plain === "/api" || plain.startsWith("/api/");
}

export function notServed(pathname: string, method: string, env: Record<string, string | undefined> = process.env): boolean {
  if (env.LEAN_OLD_ROUTES?.trim().toLowerCase() === "on" || !underApi(pathname)) return false;
  const m = method.toUpperCase();
  const open = m === "GET" || m === "HEAD" ? GET : m === "POST" ? POST : m === "OPTIONS" ? [...GET, ...POST] : [];
  return !open.some((re) => re.test(pathname));
}
