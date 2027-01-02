// node pages.mjs <appDir with playwright> name=origin ... : the change of page on a phone (390x844, 1.6 Mbit/s, 150 ms, CPU 4x slower), three times each, targets in turn.
// /markets is loaded, left alone 10 s after its rows stand, then: a market row -> Launch -> Portfolio -> Markets (bottom bar), 6 s after each.
// six runs, the order of the targets turned round in every second one
// A change = ms from the tap until the new page's own content is visible (its placeholder does not count). shift = all layout shift in the 6 s after the tap.
import { createRequire } from "module";
import fs from "fs";
const [, , dir, ...targets] = process.argv;
const { chromium } = createRequire(dir + "/")("@playwright/test");
const tab = (href) => `nav[aria-label="Bottom tab bar"] a[href="${href}"]`;
const STEPS = [
  ["markets -> trade", '[data-testid="lean-market-row"]', "trade"],
  ["trade -> create", tab("/create"), "create"],
  ["create -> portfolio", tab("/portfolio"), "portfolio"],
  ["portfolio -> markets", tab("/markets"), "markets"],
];
// analytics are kept away by name (the live devnet site loads none); never by route(), which switches the browser's cache off. The front's key is trusted by its hash (SPKI): with ignoreHTTPSErrors nothing it answers is kept in the cache
const b = await chromium.launch({ args: [`--ignore-certificate-errors-spki-list=${process.env.SPKI}`, "--host-resolver-rules=" + ["www.googletagmanager.com", "static.cloudflareinsights.com", "cloudflareinsights.com", "*.google-analytics.com", "cdn.vercel-insights.com"].map((h) => `MAP ${h} ~NOTFOUND`).join(",")], ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}) });
const out = [];
for (let run = 0; run < 6; run++) for (const t of run % 2 ? [...targets].reverse() : targets) {
  const [name, origin] = t.split("=");
  const c = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const p = await c.newPage(), d = await c.newCDPSession(p);
  await d.send("Network.enable");
  await d.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 750e3 / 8 });
  await d.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  const asked = new Map(), got = []; // bytes on the line, counted when a request ends
  let t0;
  d.on("Network.requestWillBeSent", (e) => { t0 ??= e.timestamp; asked.set(e.requestId, e.request.url); });
  d.on("Network.loadingFinished", (e) => got.push({ id: e.requestId, at: e.timestamp, n: e.encodedDataLength }));
  await p.addInitScript(() => {
    window.__shift = [];
    new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__shift.push([e.startTime, e.value]); }).observe({ type: "layout-shift", buffered: true });
    const seen = (s) => [...document.querySelectorAll(s)].some((x) => x.getClientRects().length && getComputedStyle(x).visibility !== "hidden");
    window.__is = {
      trade: () => seen('[data-testid="lean-trade-page"]') && !seen('[data-testid="lean-trade-loading"]'),
      create: () => seen('[data-testid="lean-create-page"]'),
      portfolio: () => seen('[data-testid="lean-portfolio-page"]'),
      markets: () => seen('[data-testid="lean-markets-page"]') && seen('[data-testid="lean-market-row"]'),
    };
    window.__watch = (what) => {
      window.__tap = window.__done = undefined;
      addEventListener("click", () => { window.__tap = performance.now(); }, { capture: true, once: true });
      const look = () => { if (window.__done !== undefined) return; if (window.__tap !== undefined && window.__is[what]()) window.__done = performance.now(); else requestAnimationFrame(look); };
      requestAnimationFrame(look);
    };
  });
  const row = { run, name };
  const kb = (until, js) => Math.round(got.filter((x) => x.at - t0 <= until && (!js || /\.js(\?|$)/.test(asked.get(x.id) ?? ""))).reduce((s, x) => s + x.n, 0) / 1024);
  try {
    await p.goto(origin + "/markets", { waitUntil: "commit", timeout: 60_000 });
    await p.waitForFunction(() => window.__is?.markets() && /\$\d+\.\d{2,}/.test(document.querySelector("main").innerText), null, { timeout: 60_000, polling: 100 });
    row.ready = Math.round(await p.evaluate(() => performance.now()));
    await p.waitForTimeout(10_000);
    row.first10KB = kb(10); row.first10jsKB = kb(10, true); row.beforeTapKB = kb(1e9); row.beforeTapJsKB = kb(1e9, true);
    row.firstShift = await p.evaluate(() => Math.round(window.__shift.reduce((s, x) => s + x[1], 0) * 1000) / 1000);
    for (const [step, sel, what] of STEPS) {
      const before = got.length;
      await p.evaluate((w) => window.__watch(w), what);
      await p.locator(sel).first().tap({ timeout: 30_000 });
      await p.waitForFunction(() => window.__done !== undefined, null, { timeout: 45_000, polling: 100 });
      await p.waitForTimeout(6000);
      const r = await p.evaluate(() => ({ ms: Math.round(window.__done - window.__tap), shift: Math.round(window.__shift.filter((x) => x[0] >= window.__tap).reduce((s, x) => s + x[1], 0) * 1000) / 1000 }));
      row[step] = r.ms; row[step + " shift"] = r.shift;
      row[step + " jsKB"] = Math.round(got.slice(before).filter((x) => /\.js(\?|$)/.test(asked.get(x.id) ?? "")).reduce((s, x) => s + x.n, 0) / 1024);
      if (run === 0) await p.screenshot({ path: `shot-${name}-page-${what}.png` });
    }
  } catch (e) { row.error = String(e).split("\n")[0]; await p.screenshot({ path: `shot-${name}-page-error-${run}.png` }).catch(() => {}); }
  out.push(row); console.log(JSON.stringify(row));
  await c.close();
}
await b.close();
const med = (a) => { const s = a.filter((x) => x !== undefined).sort((x, y) => x - y); return s.length === a.length ? s[(s.length - 1) >> 1] : s.length ? `${s[(s.length - 1) >> 1]} (${s.length}/${a.length})` : "not reached"; };
const keys = ["ready", "firstShift", "first10KB", "first10jsKB", "beforeTapKB", "beforeTapJsKB", ...STEPS.flatMap(([s]) => [s, s + " shift", s + " jsKB"])];
const lines = ["| what (ms, KB on the line) | " + targets.map((t) => t.split("=")[0]).join(" | ") + " |", "|---|" + targets.map(() => "---").join("|") + "|",
  ...keys.map((k) => `| ${k} | ` + targets.map((t) => { const v = out.filter((r) => r.name === t.split("=")[0]).map((r) => r[k]); return `${med(v)} [${v.join(" ")}]`; }).join(" | ") + " |")];
console.log(lines.join("\n"));
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
