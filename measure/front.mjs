// node front.mjs <https port> <app port> : https + h2 in front of `next start`, as the site's own address. Everything under /api is the devnet site's, asked at the moment it is asked here, as a visitor's page would.
import http from "node:http"; import http2 from "node:http2"; import { readFileSync } from "node:fs";
const [, , PORT, APP] = process.argv, LIVE = "https://devnet.percolator.trade";
http2.createSecureServer({ allowHTTP1: true, key: readFileSync("/tmp/front.key"), cert: readFileSync("/tmp/front.crt") }, async (req, res) => {
  const path = req.url, headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !k.startsWith(":") && !["host", "connection", "transfer-encoding", "content-length", "accept-encoding"].includes(k))), chunks = [];
  try { for await (const c of req) chunks.push(c); } catch { return; } const body = Buffer.concat(chunks);
  try {
    if (!path.startsWith("/api/")) { const up = http.request({ host: "127.0.0.1", port: APP, path, method: req.method, headers: { ...headers, host: "devnet.percolator.trade" } }, (r) => { const h = { ...r.headers }; delete h.connection; delete h["keep-alive"]; delete h["transfer-encoding"]; res.writeHead(r.statusCode, h); r.pipe(res); }); up.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); }); up.end(body); return; }
    const r = await fetch(LIVE + path, { method: req.method, body: ["GET", "HEAD"].includes(req.method) ? undefined : body, headers: { ...headers, origin: LIVE, referer: `${LIVE}/` }, signal: AbortSignal.timeout(25_000) }), got = Buffer.from(await r.arrayBuffer());
    res.writeHead(r.status, { "content-type": r.headers.get("content-type") ?? "application/json", "cache-control": r.headers.get("cache-control") ?? "no-store" }); res.end(got);
  } catch { if (!res.headersSent) res.writeHead(502); res.end(); }
}).listen(Number(PORT), () => console.log("front", PORT));
