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
const b = await pw.webkit.launch(), out = [];
for (let run = 0; run < +runs; run++) for (const t of run % 2 ? [...targets].reverse() : targets) {
  const name = t.slice(0, t.indexOf("=")), s = await relay(+new URL(t.slice(t.indexOf("=") + 1)).port), c = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, ignoreHTTPSErrors: true }), p = await c.newPage(), errors = [];
  p.on("pageerror", (e) => errors.push(String(e).slice(0, 150)));
  const at = Date.now(); bytes = 0; free = 0; let bars = null, first = null, file = 0, lib = [], price = null, fcp = null, token = null;
  await p.goto(`https://localhost:${s.address().port}${PATH}`, { waitUntil: "commit", timeout: 40_000 }).catch((e) => errors.push(String(e).split("\n")[0]));
  const look = () => p.evaluate(() => { const f = document.querySelector("[data-testid=tv-chart] iframe")?.contentWindow; let bars = false; try { bars = f.tradingViewApi.activeChart().getSeries().barsCount() > 0; } catch { /* not yet */ }
    const rows = (x, n) => { try { return x.performance.getEntriesByType("resource").filter((e) => /bundles\/library\.[^/]*js$/.test(e.name)).map((e) => `${n} ${Math.round(x.performance.timeOrigin - performance.timeOrigin + e.startTime)}-${Math.round(x.performance.timeOrigin - performance.timeOrigin + e.responseEnd)} ${Math.round(e.transferSize / 1024)}KB`); } catch { return []; } };
    return { bars, price: /\$0\.0\d+/.test(document.querySelector("main")?.innerText || ""), fcp: Math.round(performance.getEntriesByName("first-contentful-paint")[0]?.startTime ?? -1), token: [...document.querySelectorAll('[data-early-token] [data-early="s"]')].some((e) => e.textContent), first: !!document.querySelector('[data-early-bars][data-painted], [data-testid=chart-picture]:not([data-bars="0"])'), file: performance.getEntriesByType("resource").filter((e) => e.name.includes("snapshot?bars=")).length, lib: [...rows(window, "page"), ...(f ? rows(f, "frame") : [])] }; }).catch(() => ({}));
  while (Date.now() - at < (CREATE ? 20_000 : 60_000) && (CREATE ? token === null : bars === null || price === null)) { const r = await look(), now = Date.now() - at; lib = r.lib ?? lib; file = r.file ?? file; if (r.fcp > 0) fcp = r.fcp; if (r.price && price === null) price = now; if (r.token && token === null) token = now; if (r.first && first === null) first = now; if (r.bars && bars === null) bars = now; await p.waitForTimeout(50); }
  const row = { run, name, fcp, price, token, first, file, bars, kb: Math.round(bytes / 1024), lib, ...(errors.length ? { errors } : {}) }; out.push(row); console.log(JSON.stringify(row));
  await c.close(); s.close();
}
await b.close();
const med = (a) => { const s = a.filter((x) => x != null).sort((x, y) => x - y); return s[(s.length - 1) >> 1]; }, names = targets.map((t) => t.split("=")[0]);
const text = [`| WebKit ${process.env.H1 ? "HTTP/1.1" : "HTTP/2"}, ${CREATE ? "/create" : "/trade"}, middle of ${runs} | ${names.join(" | ")} |`, `|---|${names.map(() => "---|").join("")}`, ...["fcp", "price", "token", "first", "file", "bars", "kb"].map((k) => `| ${k} | ${names.map((n) => { const v = out.filter((r) => r.name === n).map((r) => r[k]); return `${med(v)} [${v.join(" ")}]`; }).join(" | ")} |`)].join("\n");
console.log(text); if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + "\n\n"); process.exit(0);
