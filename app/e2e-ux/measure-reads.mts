// usage: SLAB=... SECS=180 OUT=file npx tsx measure-reads.mts  (run from app/). One /trade/<slab> page load, no wallet, counts reads.
import { chromium } from "playwright";
import fs from "node:fs";
const base = process.env.UX_BASE_URL ?? "http://perf.test:3930";
const secs = Number(process.env.SECS ?? 180);
const browser = await chromium.launch({ args: ["--host-resolver-rules=MAP perf.test 127.0.0.1", `--unsafely-treat-insecure-origin-as-secure=${new URL(base).origin}`] });
const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
const t0 = Date.now();
const c = { rpcHttp: 0, rpcCalls: 0, rpc429: 0, byMethod: {} as Record<string, number>, ws: 0, wsFail: 0, apiOther: {} as Record<string, number>, consoleErr: 0, console429: 0 };
const per: number[] = [];
page.on("request", (r) => {
  const u = r.url();
  if (u.includes("/api/rpc")) {
    c.rpcHttp++;
    try { const b = JSON.parse(r.postData() ?? "null"); const arr = Array.isArray(b) ? b : [b]; c.rpcCalls += arr.length; for (const x of arr) c.byMethod[x?.method] = (c.byMethod[x?.method] ?? 0) + 1; } catch {}
    per.push(Math.floor((Date.now() - t0) / 60000));
  } else if (u.startsWith(base) && u.includes("/api/")) { const k = new URL(u).pathname; c.apiOther[k] = (c.apiOther[k] ?? 0) + 1; }
});
page.on("response", (r) => { if (r.url().includes("/api/rpc") && r.status() === 429) c.rpc429++; });
page.on("websocket", (w) => { c.ws++; w.on("socketerror", () => c.wsFail++); });
page.on("console", (m) => { if (m.type() === "error") { c.consoleErr++; if (/429/.test(m.text())) c.console429++; } });
await page.goto(`${base}/trade/${process.env.SLAB}`, { waitUntil: "domcontentloaded" });
await page.waitForTimeout(secs * 1000);
const perMin = [0, 1, 2].map((m) => per.filter((x) => x === m).length);
const out = { base, slab: process.env.SLAB, secs, ...c, rpcHttpPerMin: perMin, rpcCallsPerMin: +(c.rpcCalls / (secs / 60)).toFixed(1), rpcHttpPerMinAvg: +(c.rpcHttp / (secs / 60)).toFixed(1) };
fs.writeFileSync(process.env.OUT!, JSON.stringify(out, null, 2)); console.log(JSON.stringify(out));
await browser.close();
