// tsx front.mts <port> <appPort> <headAppDir> : https + h2 in front of `next start`. Everything under /api comes from the live devnet site (reading only; anything else that
// would write there is answered here), held for 20 s so that base and head get the same answers. Run from <headAppDir> so that its path aliases resolve.
import http from "node:http";
import http2 from "node:http2";
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
const [, , PORT, APP, HEAD] = process.argv;
const LIVE = "https://devnet.percolator.trade";
const { earlyTokens } = await import(`${HEAD}/lib/feeds/early.ts`);
const { mintsOfFeedList } = await import(`${HEAD}/lib/feeds/market-mints.ts`);
const held = new Map<string, { at: number; status: number; type: string; cache: string; body: Buffer }>();
const server = http2.createSecureServer({ allowHTTP1: true, key: readFileSync("/tmp/front.key"), cert: readFileSync("/tmp/front.crt") }, async (req, res) => {
  const path = req.url!, headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !k.startsWith(":") && !["host", "connection", "transfer-encoding"].includes(k))) as Record<string, string>;
  const chunks: Buffer[] = []; try { for await (const c of req) chunks.push(c as Buffer); } catch { return; }
  const body = Buffer.concat(chunks);
  try {
    if (!path.startsWith("/api/")) {
      const up = http.request({ host: "127.0.0.1", port: APP, path, method: req.method, headers: { ...headers, host: `localhost:${PORT}` } }, (r) => {
        const h = { ...r.headers }; delete h.connection; delete h["keep-alive"]; delete h["transfer-encoding"];
        res.writeHead(r.statusCode!, h); r.pipe(res);
      });
      up.on("error", () => { res.writeHead(502); res.end(); });
      up.end(body);
      return;
    }
    const read = req.method === "GET" || (req.method === "POST" && path.startsWith("/api/rpc"));
    if (!read) { res.writeHead(204); res.end(); return; }
    const key = `${req.method} ${path} ${req.method === "POST" ? body.toString().replace(/"id":\d+/g, "") : ""}`;
    let a = held.get(key);
    if (!a || Date.now() - a.at > 20_000) {
      const r = await fetch(LIVE + path, { method: req.method, body: req.method === "POST" ? body : undefined, headers: { "content-type": headers["content-type"] ?? "application/json", origin: LIVE, referer: `${LIVE}/` }, signal: AbortSignal.timeout(25_000) });
      let got = Buffer.from(await r.arrayBuffer());
      if (r.ok && path === "/api/lean/qualifying") { const j = JSON.parse(got.toString());
        // as the route does it: only tokens without a price feed
        const fed = new Set(mintsOfFeedList(await (await fetch(`${LIVE}/api/lean/feeds`, { headers: { origin: LIVE }, signal: AbortSignal.timeout(25_000) })).json()) ?? []);
        got = Buffer.from(JSON.stringify({ ...j, early: fed.size ? earlyTokens(j.results.filter((t: { mint: string }) => !fed.has(t.mint))) : [] })); }
      a = { at: Date.now(), status: r.status, type: r.headers.get("content-type") ?? "application/json", cache: r.headers.get("cache-control") ?? "no-store", body: got };
      if (r.ok) held.set(key, a);
    }
    const zip = /gzip/.test(headers["accept-encoding"] ?? "") && a.body.length > 1000;
    res.writeHead(a.status, { "content-type": a.type, "cache-control": a.cache, ...(zip ? { "content-encoding": "gzip" } : {}) });
    res.end(zip ? gzipSync(a.body) : a.body);
  } catch { if (!res.headersSent) res.writeHead(502); res.end(); }
});
server.listen(Number(PORT), () => console.log("front", PORT));
