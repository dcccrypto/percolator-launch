// node webkit.mjs <appDir> <runs> name=origin ... : /trade/<market> in WebKit (the engine of Safari and of every browser on an iPhone), 390x844, behind a line of 1.6 Mbit/s with 150 ms.
// WebKit has no switch for a slow line: a plain TCP relay in this script is the line, one for all connections. No slowing of the processor. bars = TradingView's series has bars; kb = bytes on the line
// until then; lib = every request for the library's main file, as the page (fetch) or the chart's own frame (script) made it, with what came down the line for it.
import net from "node:net"; import fs from "node:fs"; import { createRequire } from "module";
const [, , dir, runs, ...targets] = process.argv, eng = "webkit", pw = createRequire(dir + "/")("@playwright/test");
const RATE = 200_000, HALF = 75, PATH = process.env.PAGE ?? "/trade/54Zepkt7yby91JVB6kyyPswpvjt8FFQaEfpmfhwvHHqC", CREATE = PATH === "/create";
let free = 0, bytes = 0; // the line: one for all connections
const relay = (port) => new Promise((ok) => { const s = net.createServer((a) => { const z = net.connect(port, "127.0.0.1"); a.setNoDelay(); z.setNoDelay();
  a.on("data", (d) => setTimeout(() => z.writable && z.write(d), HALF)); 
  z.on("data", (d) => { let left = 0; for (let i = 0; i < d.length; i += 4096) { const c = d.subarray(i, i + 4096), now = Date.now(); free = Math.max(free, now) + c.length / RATE * 1000; bytes += c.length; left++; setTimeout(() => { if (a.writable) a.write(c); if (--left === 0) z.resume(); }, free - now + HALF); } z.pause(); });
  const end = () => setTimeout(() => { a.destroy(); z.destroy(); }, 300); a.on("close", end); z.on("close", () => setTimeout(end, free - Date.now() > 0 ? free - Date.now() : 0)); a.on("error", end); z.on("error", end); }); s.listen(0, "127.0.0.1", () => ok(s)); });
const b = await pw.webkit.launch();
for (const t of targets) for (const page of ["/trade/54Zepkt7yby91JVB6kyyPswpvjt8FFQaEfpmfhwvHHqC", "/stake"]) {
  const name = t.slice(0, t.indexOf("=")), s = await relay(+new URL(t.slice(t.indexOf("=") + 1)).port), c = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, ignoreHTTPSErrors: true }), p = await c.newPage();
  await p.addInitScript(() => { const f = window.fetch; window.__f = []; window.fetch = function (u, o) { if (/snapshot/.test(String(u))) window.__f.push([String(u).slice(-40, -20), o?.cache ?? "-", Math.round(performance.now())]); return f.apply(this, arguments); }; });
  bytes = 0; free = 0; await p.goto(`https://localhost:${s.address().port}${page}`, { waitUntil: "commit", timeout: 40_000 });
  await p.waitForTimeout(14_000);
  console.log(JSON.stringify({ name, page: page.slice(0, 7), ua: await p.evaluate(() => navigator.userAgent.slice(-60)), fetched: await p.evaluate(() => window.__f), res: await p.evaluate(() => performance.getEntriesByType("resource").filter((e) => /snapshot/.test(e.name)).map((e) => [e.name.slice(-40, -20), e.initiatorType, e.transferSize, e.decodedBodySize, Math.round(e.startTime), Math.round(e.responseStart), Math.round(e.responseEnd)])) }));
  await c.close(); s.close();
}
await b.close(); process.exit(0);
