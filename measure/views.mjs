// node views.mjs <appDir> <runs> name=origin ... : the other pages on the same phone, until their own first data stands on the screen (the marks of sp.mjs); targets in turn
import { createRequire } from "module"; import fs from "fs";
const [, , dir, runs, ...targets] = process.argv; const { chromium } = createRequire(dir + "/")("@playwright/test");
const PAGES = { "/": /\$0\.0\d+/, "/markets": /\$0\.0\d+/, "/stake": /Your stake|\$\d/, "/create": /Liquidity/, "/portfolio": /connect|wallet/i };
// analytics are kept away by name (the live devnet site loads none); never by route(), which switches the browser's cache off. The front's key is trusted by its hash (SPKI): with ignoreHTTPSErrors nothing it answers is kept in the cache
const b = await chromium.launch({ args: [`--ignore-certificate-errors-spki-list=${process.env.SPKI}`, "--host-resolver-rules=" + ["www.googletagmanager.com", "static.cloudflareinsights.com", "cloudflareinsights.com", "*.google-analytics.com", "cdn.vercel-insights.com"].map((h) => `MAP ${h} ~NOTFOUND`).join(",")], ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}) }), out = [];
for (let run = 0; run < +runs; run++) for (const [path, want] of Object.entries(PAGES)) for (const t of run % 2 ? [...targets].reverse() : targets) {
  const name = t.slice(0, t.indexOf("=")), origin = t.slice(t.indexOf("=") + 1), c = await b.newContext({ viewport: { width: 390, height: 844 } }), p = await c.newPage(), d = await c.newCDPSession(p);
  await d.send("Network.enable"); await d.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 750e3 / 8 }); await d.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await p.addInitScript(() => { window.__cls = 0; new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: "layout-shift", buffered: true }); });
  let ms = null, cls = null; const at = Date.now();
  try { await p.goto(origin + path, { waitUntil: "commit", timeout: 40_000 }); await p.waitForFunction((s) => new RegExp(s.src, s.f).test(document.querySelector("main")?.innerText || ""), { src: want.source, f: want.flags }, { timeout: 30_000, polling: 50 }); ms = Date.now() - at; await p.waitForTimeout(1200); cls = await p.evaluate(() => Math.round(window.__cls * 1000) / 1000); } catch { /* not reached */ }
  const row = { run, path, name, ms, cls }; out.push(row); console.log(JSON.stringify(row)); await c.close();
}
await b.close();
const med = (a) => { const s = a.filter((x) => x != null).sort((x, y) => x - y); return s.length ? s[(s.length - 1) >> 1] : "-"; }, names = targets.map((t) => t.split("=")[0]);
const text = [`| first data, ms (layout shift), middle of ${runs} | ${names.join(" | ")} |`, `|---|${names.map(() => "---|").join("")}`, ...Object.keys(PAGES).map((k) => `| ${k} | ${names.map((n) => { const r = out.filter((x) => x.name === n && x.path === k); return `${med(r.map((x) => x.ms))} [${r.map((x) => x.ms).join(" ")}] (${med(r.map((x) => x.cls))})`; }).join(" | ")} |`)].join("\n");
console.log(text); if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + "\n\n");
