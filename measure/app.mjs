// node app.mjs <appDir> <runs> name=origin ... : trade.mjs until the trade page's own content stands, and what decides when: the age of the page's file, the reads that went to a node, the long tasks
// ms from the start of the load. price = a price in the page's text; app = the app's own page; box = a Long button that can be pressed; connect = a connect button that can be pressed;
// picture = the stand-in with real bars; bars = TradingView's own series has bars. KB = on the line until the bars.
import { createRequire } from "module"; import fs from "fs";
const [, , dir, runs, ...targets] = process.argv; const { chromium } = createRequire(dir + "/")("@playwright/test");
const PATH = "/trade/54Zepkt7yby91JVB6kyyPswpvjt8FFQaEfpmfhwvHHqC", KEYS = ["fcp", "price", "box", "connect", "app", "skeleton", "picture", "iframe", "bars", "cls", "kb", "jsKB", "tvKB"];
// analytics are kept away by name (the live devnet site loads none); never by route(), which switches the browser's cache off. The front's key is trusted by its hash (SPKI): with ignoreHTTPSErrors nothing it answers is kept in the cache
const b = await chromium.launch({ args: [`--ignore-certificate-errors-spki-list=${process.env.SPKI}`, "--host-resolver-rules=" + ["www.googletagmanager.com", "static.cloudflareinsights.com", "cloudflareinsights.com", "*.google-analytics.com", "cdn.vercel-insights.com"].map((h) => `MAP ${h} ~NOTFOUND`).join(",")], ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}) }), out = [];
for (let run = 0; run < +runs; run++) for (const t of run % 2 ? [...targets].reverse() : targets) {
  const name = t.slice(0, t.indexOf("=")), origin = t.slice(t.indexOf("=") + 1);
  const c = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }), p = await c.newPage(), d = await c.newCDPSession(p);
  const errors = []; p.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
  await d.send("Network.enable"); await d.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 750e3 / 8 }); await d.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  const reqs = new Map(); let t0 = null;
  p.on("request", (q) => { const now = Date.now(); t0 ??= now; reqs.set(q, { u: q.url(), at: now - t0, type: q.resourceType(), b: (q.postData() || "") }); });
  p.on("requestfinished", async (q) => { const x = reqs.get(q); if (!x) return; x.end = Date.now() - t0; try { const s = await q.sizes(); x.kb = (s.responseBodySize + s.responseHeadersSize) / 1024; } catch { /* gone */ } });
  p.on("requestfailed", (q) => { const x = reqs.get(q); if (x) x.failed = q.failure()?.errorText; });
  await p.addInitScript(() => { if (window !== top) return; window.__m = { cls: 0 }; window.__l = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__l.push([Math.round(e.startTime), Math.round(e.duration)]); }).observe({ type: "longtask", buffered: true });
    const t = setInterval(() => { const b = window.__LEAN_BOOT__; if (b && b.snap && !b.__seen) { b.__seen = 1; b.snap.then((j) => { window.__m.fileAt = Math.round(performance.now()); window.__m.fileAge = j ? Date.now() - (j.seenAt ?? j.at) : "none"; window.__m.partial = j && j.partial; window.__keys = j ? Object.keys(j.entries) : []; }); clearInterval(t); } }, 20);
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__m.cls += e.value; }).observe({ type: "layout-shift", buffered: true });
    const q = (s) => document.querySelector(s), seen = (e) => !!e && e.getClientRects().length > 0;
    const look = () => { const m = window.__m, set = (k, v) => { if (v && m[k] === undefined) m[k] = Math.round(performance.now()); };
      set("price", m.price !== undefined || /\$0\.0\d+/.test(q("main")?.innerText || ""));
      if (m.box === undefined) set("box", [...document.querySelectorAll("button")].some((x) => seen(x) && !x.disabled && /^Long/.test(x.innerText.trim())));
      if (m.connect === undefined) set("connect", [...document.querySelectorAll("button")].some((x) => seen(x) && !x.disabled && /^connect/i.test(x.innerText.trim()) && Object.keys(x).some((k) => k.startsWith("__reactProps"))));
      set("app", q("[data-testid=lean-trade-page]") && !q("[data-testid=lean-trade-loading]")); set("skeleton", q("[data-testid=chart-skeleton]")); set("picture", q('[data-testid=chart-picture]:not([data-bars="0"])')); set("iframe", q("[data-testid=tv-chart] iframe")); set("ready", q("[data-testid=tv-chart][data-ready]")); };
    new MutationObserver(look).observe(document, { subtree: true, childList: true, attributes: true }); setInterval(look, 100); });
  const at = Date.now(); let bars = null, m = {};
  try { await p.goto(origin + PATH, { waitUntil: "commit", timeout: 40_000 });
    while (Date.now() - at < 40_000 && bars === null) { if ((await p.evaluate(() => window.__m?.app).catch(() => null)) !== undefined) break; const f = p.frames().find((x) => x.url().includes("/charting_library/")); if (f && await f.evaluate(() => window.tradingViewApi?.activeChart().getSeries().barsCount?.() > 0).catch(() => false)) bars = Date.now() - at; else await p.waitForTimeout(100); }
    m = await p.evaluate(() => ({ ...window.__m, fcp: Math.round(performance.getEntriesByName("first-contentful-paint")[0]?.startTime) })); } catch (e) { errors.push(String(e).split("\n")[0]); }
  await p.waitForTimeout(300); const rows = [...reqs.values()].filter((x) => bars === null || x.at < bars), kb = (f) => Math.round(rows.filter((x) => x.end && (bars === null || x.end <= bars) && f(x.u)).reduce((s, x) => s + (x.kb || 0), 0));
  const row = { run, name, ...m, cls: Math.round((m.cls || 0) * 1000) / 1000, bars, kb: kb(() => true), jsKB: kb((u) => /\/_next\/.*\.js/.test(u)), tvKB: kb((u) => u.includes("/charting_library/")), errors: errors.length ? errors : undefined };
  { const keys = await p.evaluate(() => (window.__keys ?? [])), sort = (v) => Array.isArray(v) ? v.map(sort) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, x]) => [k, sort(x)])) : v;
    console.log(`== ${run} ${name} connect ${m.connect} app ${m.app} file ${m.fileAt} age ${m.fileAge} partial ${m.partial}`);
    for (const x of [...reqs.values()]) if (/api\/(rpc|lean\/(feeds|snapshot))/.test(x.u)) { let what = ""; try { const j = JSON.parse(x.b); what = [].concat(j).map((c) => `${c.method}${keys.includes(`${c.method}:${JSON.stringify(sort(c.params ?? []))}`) ? "(in file)" : "(NOT in file)"}${c.method === "getMultipleAccounts" ? "x" + c.params[0].length + ":" + c.params[0][0].slice(0, 6) : ""}`).join(", "); } catch { /* a GET */ } console.log(`   ${x.at} ${x.end ?? "-"} ${x.u.replace(origin, "").slice(0, 40)} ${what}`); }
    console.log("   tasks " + (await p.evaluate(() => window.__l)).filter(([a]) => a > 4500).map(([a, n]) => `${a}+${n}`).join(" ")); }
  out.push(row); console.log(JSON.stringify(row));
  fs.mkdirSync("out", { recursive: true }); if (run === 0) { await p.waitForTimeout(1500); await p.screenshot({ path: `out/trade-${name}.png` }); } { fs.writeFileSync(`out/wf-${name}-${run}.txt`, rows.sort((a, z) => a.at - z.at).map((x) => `${String(x.at).padStart(6)} ${String(x.end ?? "-").padStart(6)} ${String(Math.round(x.kb ?? 0)).padStart(4)}KB ${x.type.slice(0, 6).padEnd(6)} ${x.u.replace(origin, "").slice(0, 130)} ${x.failed ?? ""}`).join("\n")); }
  await c.close();
}
await b.close();
const med = (a) => { const s = a.filter((x) => x != null).sort((x, y) => x - y); return s.length ? s[(s.length - 1) >> 1] : "-"; }, names = targets.map((t) => t.split("=")[0]);
const text = [`| /trade, middle of ${runs} | ${names.join(" | ")} |`, `|---|${names.map(() => "---|").join("")}`, ...KEYS.map((k) => `| ${k} | ${names.map((n) => { const v = out.filter((r) => r.name === n).map((r) => r[k]); return `${med(v)} [${v.join(" ")}]`; }).join(" | ")} |`)].join("\n");
console.log(text); if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + "\n\n");
