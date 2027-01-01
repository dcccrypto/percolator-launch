// node front.mjs <port> <appPort> : https + h2 in front of `next start`. /api and the chart library come from the live devnet site (reading only; anything that would write is answered
// here); an answer is held 20 s (the library for good), so that all targets get the same ones.
import http from "node:http"; import http2 from "node:http2"; import https from "node:https"; import { readFileSync } from "node:fs"; import { gzipSync } from "node:zlib";
const [, , PORT, APP] = process.argv, LIVE = "https://devnet.percolator.trade", held = new Map();
(process.env.H1 ? https.createServer.bind(https) : http2.createSecureServer.bind(http2))({ allowHTTP1: true, key: readFileSync("/tmp/front.key"), cert: readFileSync("/tmp/front.crt") }, async (req, res) => {
  const path = req.url, headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !k.startsWith(":") && !["host", "connection", "transfer-encoding"].includes(k)));
  const chunks = []; try { for await (const c of req) chunks.push(c); } catch { return; } const body = Buffer.concat(chunks);
  try {
    const lib = path.startsWith("/charting_library/");
    if (!path.startsWith("/api/") && !lib) {
      const up = http.request({ host: "127.0.0.1", port: APP, path, method: req.method, headers: { ...headers, host: `localhost:${PORT}` } }, (r) => { const h = { ...r.headers }; delete h.connection; delete h["keep-alive"]; delete h["transfer-encoding"]; res.writeHead(r.statusCode, h); r.pipe(res); });
      up.on("error", () => { res.writeHead(502); res.end(); }); up.end(body); return;
    }
    if (!(req.method === "GET" || (req.method === "POST" && path.startsWith("/api/rpc")))) { res.writeHead(204); res.end(); return; }
    const text = req.method === "POST" ? body.toString() : "", ID = /"id":("[^"]*"|\d+)/, one = text && !text.trimStart().startsWith("["), asked = one ? ID.exec(text)?.[0] : null;
    const key = `${req.method} ${path} ${one ? text.replace(ID, "") : text}`; let a = held.get(key);
    const file = path.startsWith("/api/lean/snapshot"); // the page's file: one for the whole run, always 15 s old (its age decides which of two ways the page starts, and the turns of the targets fell in step with it)
    if (!a || (!lib && !file && Date.now() - a.at > 20_000)) {
      const r = await fetch(LIVE + path, { method: req.method, body: req.method === "POST" ? body : undefined, headers: { "content-type": headers["content-type"] ?? "application/json", origin: LIVE, referer: `${LIVE}/` }, signal: AbortSignal.timeout(25_000) });
      const raw = Buffer.from(await r.arrayBuffer());
      a = { at: Date.now(), status: r.status, h: { "content-type": r.headers.get("content-type") ?? "application/json", "cache-control": r.headers.get("cache-control") ?? "no-store", ...(lib && r.headers.get("content-security-policy") ? { "content-security-policy": r.headers.get("content-security-policy") } : {}) }, raw, zip: raw.length > 1000 ? gzipSync(raw) : null };
      if (r.ok) held.set(key, a);
    }
    if (asked) { const own = Buffer.from(a.raw.toString().replace(ID, () => asked)); a = { ...a, raw: own, zip: a.zip && gzipSync(own) }; } // the answer carries the id of this request
    if (file && a.status === 200) { const own = Buffer.from(a.raw.toString().replace(/"at":\d+/, `"at":${Date.now() - 15_000}`)); a = { ...a, raw: own, zip: a.zip && gzipSync(own) }; }
    const zip = a.zip && /gzip/.test(headers["accept-encoding"] ?? "");
    res.writeHead(a.status, { ...a.h, ...(zip ? { "content-encoding": "gzip" } : {}) }); res.end(zip ? a.zip : a.raw);
  } catch { if (!res.headersSent) res.writeHead(502); res.end(); }
}).listen(Number(PORT), () => console.log("front", PORT));
