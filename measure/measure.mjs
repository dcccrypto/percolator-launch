// node measure.mjs <appDir with playwright> name=origin ... : three loads each of /create and /trade/<market> as a phone (390x844, 1.6 Mbit/s, 150 ms, CPU 4x slower), taken in turn.
// Marks are ms from the start of the load. tokens = a price stands in the trending list; app = the app's own page is there; price/box = a price and a Long button stand on /trade.
import { createRequire } from "module";
import fs from "fs";
const [, , dir, ...targets] = process.argv;
const { chromium } = createRequire(dir + "/")("@playwright/test");
const TRADE = "/trade/54Zepkt7yby91JVB6kyyPswpvjt8FFQaEfpmfhwvHHqC";
const PAGES = { "/create": ["frame", "listIn", "painted", "tokens", "app"], [TRADE]: ["price", "box", "app"], "/markets": ["rows"] };
const b = await chromium.launch();
for (const t of targets) {
  const [name, origin] = t.split("=");
  const c = await b.newContext({ ignoreHTTPSErrors: true }), html = await (await c.request.get(origin + "/create")).text();
  fs.writeFileSync(`create-${name}.html`, html);
  console.log(JSON.stringify({ html: name, rows: html.split('data-early-token=""').length - 1, preload: /rel="preload"[^>]*qualifying|qualifying[^>]*rel="preload"/.test(html) }));
  await c.close();
}
const out = [];
for (let run = 0; run < 3; run++) for (const [path, marks] of Object.entries(PAGES)) for (const t of targets) {
  const [name, origin] = t.split("=");
  const c = await b.newContext({ viewport: { width: 390, height: 844 }, ignoreHTTPSErrors: true });
  const p = await c.newPage(), d = await c.newCDPSession(p);
  await d.send("Network.enable");
  await d.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 750e3 / 8 });
  await d.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  const js = new Map(), asked = [];
  d.on("Network.requestWillBeSent", (e) => { js.set(e.requestId, { u: e.request.url, at: e.timestamp }); asked.push(e.request.url); });
  d.on("Network.loadingFinished", (e) => { const x = js.get(e.requestId); if (x) { x.bytes = e.encodedDataLength; x.end = e.timestamp; } });
  await p.addInitScript(() => {
    window.__m = {}; window.__cls = 0; window.__moved = []; window.__trace = [];
    // where the parts of /create stand, each time that changes
    let was = "";
    setInterval(() => {
      if (location.pathname !== "/create" || window.__trace.length > 40) return;
      const at = (s) => [...document.querySelectorAll(s)].filter((x) => x.getClientRects().length).map((x) => { const r = x.getBoundingClientRect(); return `${Math.round(r.y)}+${Math.round(r.height)}`; }).join(",");
      const now = ["header", "h1", "[data-testid=start-which]", "[data-testid=start-qualifying]", "[data-testid=create-early]", "[data-testid=launch-panel]", "[data-testid=lean-page-loading]"].map(at).join(" | ") + " font " + document.fonts.status + " css " + document.styleSheets.length;
      if (now !== was) { was = now; window.__trace.push([Math.round(performance.now()), now]); }
    }, 50);
    new PerformanceObserver((l) => { for (const e of l.getEntries()) if (!e.hadRecentInput) { window.__cls += e.value; if (e.value > 0.01) window.__moved.push([Math.round(e.startTime), +e.value.toFixed(3), (e.sources || []).slice(0, 3).map((x) => { const n = x.node && (x.node.nodeType === 1 ? x.node : x.node.parentElement); return `${n ? n.tagName + ":" + (n.getAttribute("data-testid") || String(n.className).slice(0, 40)) : "?"} y${Math.round(x.previousRect.y)}h${Math.round(x.previousRect.height)}>y${Math.round(x.currentRect.y)}h${Math.round(x.currentRect.height)}`; })]); } }).observe({ type: "layout-shift", buffered: true });
    const seen = (el) => !!el && el.getClientRects().length > 0;
    const look = () => {
      const q = (s) => document.querySelector(s), m = window.__m, now = () => Math.round(performance.now());
      const set = (k, v) => { if (v && m[k] === undefined) m[k] = now(); };
      if (location.pathname === "/create") {
        set("frame", !!q("[data-early-token]"));
        set("listIn", !!window.__LEAN_BOOT__?.trending);
        set("painted", [...document.querySelectorAll('[data-early-token] [data-early="p"]')].some((x) => x.textContent));
        set("tokens", [...document.querySelectorAll("[data-testid=start-qualifying] li")].some((li) => seen(li) && li.innerText.includes("$")));
        set("app", seen(q("[data-testid=launch-panel]")));
      } else if (location.pathname === "/markets") {
        set("rows", seen(q("main")) && /\$\d+\.\d{2,}/.test(q("main").innerText));
      } else {
        set("price", seen(q("main")) && /\$\d+\.\d{2,}/.test(q("main").innerText));
        set("box", [...document.querySelectorAll("button")].some((x) => seen(x) && !x.disabled && /^Long/.test(x.innerText.trim())));
        set("app", !!q("[data-testid=lean-trade-page]") && !q("[data-testid=lean-trade-loading]"));
      }
    };
    new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
    setInterval(look, 100);
  });
  let m = {};
  try {
    await p.goto(origin + path, { waitUntil: "commit", timeout: 60_000 });
    if (run === 0 && path === "/create") { await p.waitForFunction(() => window.__m.tokens !== undefined, null, { timeout: 60_000, polling: 100 }); await p.screenshot({ path: `shot-${name}-create-first.png` }); }
    await p.waitForFunction((k) => k.filter((x) => !["frame", "listIn", "painted"].includes(x)).every((x) => window.__m[x] !== undefined), marks, { timeout: 60_000, polling: 100 });
  } catch { /* what was not reached stays empty */ }
  await p.waitForTimeout(2000);
  try { m = await p.evaluate(() => ({ ...window.__m, cls: Math.round(window.__cls * 1000) / 1000, moved: window.__moved, trace: run === 0 && location.pathname === "/create" ? window.__trace : undefined, fcp: Math.round(performance.getEntriesByName("first-contentful-paint")[0]?.startTime) })); } catch {}
  await p.waitForTimeout(path === "/markets" ? 8000 : 500);
  const done = [...js.values()].filter((x) => x.bytes !== undefined), t0 = Math.min(...[...js.values()].map((x) => x.at));
  const script = done.filter((x) => /\.js(\?|$)/.test(x.u) && (x.end - t0) * 1000 <= (m.app ?? 60_000));
  const twice = (part) => asked.filter((u) => u.includes(part)).length;
  const row = { run, page: path === TRADE ? "/trade" : path, name, ...m, jsKB: Math.round(script.reduce((s, x) => s + x.bytes, 0) / 1024), qualifying: twice("/api/lean/qualifying"), head: twice("snapshot?head=") };
  if (path === "/markets") row.page = "/markets";
  out.push(row); console.log(JSON.stringify(row));
  if (run === 0) await p.screenshot({ path: `shot-${name}-${row.page.slice(1)}.png` });
  await c.close();
}
await b.close();
const med = (a) => { const s = a.filter((x) => x !== undefined).sort((x, y) => x - y); return s.length === a.length ? s[(s.length - 1) >> 1] : s.length ? `${s[(s.length - 1) >> 1]} (${s.length}/${a.length})` : "not reached"; };
const lines = ["| page | what | " + targets.map((t) => t.split("=")[0]).join(" | ") + " |", "|---|---|" + targets.map(() => "---").join("|") + "|"];
for (const [path, marks] of Object.entries(PAGES)) for (const k of ["fcp", ...marks, "cls", "jsKB", "qualifying", "head"]) {
  const page = path === TRADE ? "/trade" : path;
  lines.push(`| ${page} | ${k} | ` + targets.map((t) => { const rs = out.filter((r) => r.page === page && r.name === t.split("=")[0]).map((r) => r[k]); return `${med(rs)} [${rs.join(" ")}]`; }).join(" | ") + " |");
}
console.log(lines.join("\n"));
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
