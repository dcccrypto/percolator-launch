// node walk.mjs <appDir> <runs> name=origin ... : a visitor with a stand-in wallet (an address, it signs nothing; the front sends nothing) on the same slow phone. On /trade/<market>: presses Connect as soon as it can be
// pressed, picks the wallet, presses Long, types 20, presses the order button. ms from the start of the load: canConnect, connected, sheet, ready (the order button can be pressed), asked (the wallet is asked to sign).
// Then the change of page before the chart stands: a second load, Launch pressed in the bar at 9 s -> its own page (early); the same at 14 s (later). order = from the press to the wallet's question; order13, order16 = the same where the button is pressed at 13 s and at 16 s, or as soon as it can be.
import { createRequire } from "module"; import fs from "fs";
const [, , dir, runs, ...targets] = process.argv, rq = createRequire(dir + "/"), { chromium } = rq("@playwright/test"), { PublicKey } = rq("@solana/web3.js");
const WHO = process.env.WHO ?? "FG2kBWPgqvmwG6kGuUYV5Butcr8FHMGtKrbUcutHvb42", PATH = "/trade/54Zepkt7yby91JVB6kyyPswpvjt8FFQaEfpmfhwvHHqC", KEYS = ["canConnect", "connected", "sheet", "ready", "asked", "order", "order13", "order16", "early", "later"];
// analytics are kept away by name (the live devnet site loads none); never by route(), which switches the browser's cache off. The front's key is trusted by its hash (SPKI): with ignoreHTTPSErrors nothing it answers is kept in the cache
const b = await chromium.launch({ args: [`--ignore-certificate-errors-spki-list=${process.env.SPKI}`, "--host-resolver-rules=" + ["www.googletagmanager.com", "static.cloudflareinsights.com", "cloudflareinsights.com", "*.google-analytics.com", "cdn.vercel-insights.com"].map((h) => `MAP ${h} ~NOTFOUND`).join(",")], ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}) }), out = [];
const open = async (origin, wallet) => {
  const c = await b.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true }), p = await c.newPage(), d = await c.newCDPSession(p);
  await d.send("Network.enable"); await d.send("Network.emulateNetworkConditions", { offline: false, latency: 150, downloadThroughput: 1.6e6 / 8, uploadThroughput: 750e3 / 8 }); await d.send("Emulation.setCPUThrottlingRate", { rate: +(process.env.CPU ?? 4) });
  if (wallet) await c.addInitScript(({ address, pub }) => { if (window !== top) return; window.__asked = [];
    const chains = ["solana:devnet"], account = { address, publicKey: new Uint8Array(pub), chains, features: ["solana:signTransaction", "solana:signMessage"] }, ls = []; let accounts = [];
    const no = (what) => async () => { window.__asked.push([what, Math.round(performance.now())]); throw new Error("User rejected the request."); };
    const w = { version: "1.0.0", name: "Test Wallet", chains, get accounts() { return accounts; }, icon: "data:image/svg+xml;base64," + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"/>'),
      features: { "standard:connect": { version: "1.0.0", connect: async () => { accounts = [account]; ls.forEach((l) => l({ accounts })); return { accounts }; } }, "standard:disconnect": { version: "1.0.0", disconnect: async () => {} }, "standard:events": { version: "1.0.0", on: (e, l) => { ls.push(l); return () => {}; } }, "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: new Set(["legacy", 0]), signTransaction: no("tx") }, "solana:signMessage": { version: "1.0.0", signMessage: no("message") } } };
    const reg = (api) => api.register(w); window.addEventListener("wallet-standard:app-ready", (e) => reg(e.detail)); window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: reg }));
  }, { address: WHO, pub: [...new PublicKey(WHO).toBytes()] });
  await p.goto(origin + PATH, { waitUntil: "commit", timeout: 40_000 }); return { c, p };
};
/** what was on the line while the order sheet was waited for, where that took more than 2 s */
const watch = (p) => { const R = new Map(); p.on("request", (q) => R.set(q, { a: Date.now(), u: q.url(), b: (q.postData() || "").replace(/"jsonrpc":"2.0",/g, "").slice(0, 150) })); const end = (q) => { const x = R.get(q); if (x) x.z = Date.now(); }; p.on("requestfinished", end); p.on("requestfailed", end); return R; };
const slow = async (p, R, row) => { if (row.sheet - row.connected < 2_000) return; const zero = Date.now() - (await now(p)); console.log("SLOW SHEET", row.name ?? "", row.connected, row.sheet); for (const x of R.values()) if (x.a - zero < row.sheet && (!x.z || x.z - zero > row.connected - 300)) console.log("  ", x.a - zero, x.z ? x.z - zero : "-", x.u.slice(0, 120), x.b); };
const now = (p) => p.evaluate(() => Math.round(performance.now()));
for (let run = 0; run < +runs; run++) for (const t of run % 2 ? [...targets].reverse() : targets) {
  const name = t.slice(0, t.indexOf("=")), origin = t.slice(t.indexOf("=") + 1), row = { run, name }, rowAll = row; let { c, p } = await open(origin, true), at = "connect"; const R = watch(p);
  try {
    await p.waitForFunction(() => { const x = document.querySelector('[data-testid="wallet-connect"]'); return x && !x.disabled && Object.keys(x).some((k) => k.startsWith("__reactProps")); }, null, { timeout: 40_000, polling: 50 }); row.canConnect = await now(p);
    await p.locator('[data-testid="wallet-connect"]').first().click({ timeout: 10_000 }); const isIn = (a) => [...document.querySelectorAll("button")].some((x) => (x.getAttribute("aria-label") || "").includes(a));
    // one wallet alone is taken at once; where there is a list it is picked
    for (let i = 0; i < 200 && !(await p.evaluate(isIn, WHO.slice(0, 4))); i++) { const pick = p.getByText("Test Wallet", { exact: false }).first(); if (await pick.isVisible().catch(() => false)) await pick.click({ timeout: 500 }).catch(() => {}); await p.waitForTimeout(50); }
    await p.waitForFunction((a) => [...document.querySelectorAll("button")].some((x) => (x.getAttribute("aria-label") || "").includes(a)), WHO.slice(0, 4), { timeout: 15_000, polling: 50 }); row.connected = await now(p); at = "sheet";
    await p.locator('[data-testid="phone-long"]').click({ timeout: 20_000 }); await p.locator('[data-testid="ticket-sheet"] input').first().waitFor({ state: "visible", timeout: 20_000 }); row.sheet = await now(p); await slow(p, R, row); at = "amount";
    await p.locator('[data-testid="ticket-sheet"] input').first().fill("20"); at = "order";
    const go = p.locator(`[data-testid="ticket-sheet"] [data-testid="seat-submit"]`).first(); await go.waitFor({ timeout: 20_000 });
    const end = Date.now() + 25_000; while (Date.now() < end && !(await go.isEnabled().catch(() => false))) await p.waitForTimeout(50); row.ready = await now(p); row.says = (await go.innerText()).replace(/\n+/g, " ").slice(0, 60);
    while (!(await go.isEnabled().catch(() => false)) && (await now(p)) < 60_000) await p.waitForTimeout(50); row.ready = await now(p); await go.click({ timeout: 20_000 }); await p.waitForFunction(() => window.__asked.length > 0, null, { timeout: 20_000, polling: 50 }); [row.what, row.asked] = await p.evaluate(() => window.__asked[0]); row.order = row.asked - row.ready;
  } catch (e) { row.stopped = at; row.error = String(e).split("\n")[0].slice(0, 160); console.log("STOPPED", name, at, String(e).slice(0, 1400)); fs.mkdirSync("out", { recursive: true }); await p.screenshot({ path: `out/stopped-${name}-${run}-${Date.now() % 1e5}.png` }).catch(() => {}); row.text = (await p.evaluate(() => (document.querySelector('[data-testid="ticket-sheet"]') ?? document.body).innerText).catch(() => "")).replace(/\n+/g, " / ").slice(0, 400); }
  if (run === 0) { fs.mkdirSync("out", { recursive: true }); await p.screenshot({ path: `out/walk-${name}.png` }); } await c.close();
  for (const when of [13_000, 16_000]) {
    ({ c, p } = await open(origin, true)); at = "connect"; const R = watch(p), row = { name };
  try {
    await p.waitForFunction(() => { const x = document.querySelector('[data-testid="wallet-connect"]'); return x && !x.disabled && Object.keys(x).some((k) => k.startsWith("__reactProps")); }, null, { timeout: 40_000, polling: 50 }); row.canConnect = await now(p);
    await p.locator('[data-testid="wallet-connect"]').first().click({ timeout: 10_000 }); const isIn = (a) => [...document.querySelectorAll("button")].some((x) => (x.getAttribute("aria-label") || "").includes(a));
    // one wallet alone is taken at once; where there is a list it is picked
    for (let i = 0; i < 200 && !(await p.evaluate(isIn, WHO.slice(0, 4))); i++) { const pick = p.getByText("Test Wallet", { exact: false }).first(); if (await pick.isVisible().catch(() => false)) await pick.click({ timeout: 500 }).catch(() => {}); await p.waitForTimeout(50); }
    await p.waitForFunction((a) => [...document.querySelectorAll("button")].some((x) => (x.getAttribute("aria-label") || "").includes(a)), WHO.slice(0, 4), { timeout: 15_000, polling: 50 }); row.connected = await now(p); at = "sheet";
    await p.locator('[data-testid="phone-long"]').click({ timeout: 20_000 }); await p.locator('[data-testid="ticket-sheet"] input').first().waitFor({ state: "visible", timeout: 20_000 }); row.sheet = await now(p); await slow(p, R, row); at = "amount";
    await p.locator('[data-testid="ticket-sheet"] input').first().fill("20"); at = "order";
    const go = p.locator(`[data-testid="ticket-sheet"] [data-testid="seat-submit"]`).first(); await go.waitFor({ timeout: 20_000 });
    const end = Date.now() + 25_000; while (Date.now() < end && !(await go.isEnabled().catch(() => false))) await p.waitForTimeout(50); row.ready = await now(p); row.says = (await go.innerText()).replace(/\n+/g, " ").slice(0, 60);
    while ((await now(p)) < when) await p.waitForTimeout(50); row.ready = await now(p); while (!(await go.isEnabled().catch(() => false)) && (await now(p)) < 60_000) await p.waitForTimeout(50); row.ready = await now(p); await go.click({ timeout: 20_000 }); await p.waitForFunction(() => window.__asked.length > 0, null, { timeout: 20_000, polling: 50 }); [row.what, row.asked] = await p.evaluate(() => window.__asked[0]); row.order = row.asked - row.ready;
  } catch (e) { row.stopped = at; row.error = String(e).split("\n")[0].slice(0, 160); console.log("STOPPED", name, at, String(e).slice(0, 1400)); fs.mkdirSync("out", { recursive: true }); await p.screenshot({ path: `out/stopped-${name}-${run}-${Date.now() % 1e5}.png` }).catch(() => {}); row.text = (await p.evaluate(() => (document.querySelector('[data-testid="ticket-sheet"]') ?? document.body).innerText).catch(() => "")).replace(/\n+/g, " / ").slice(0, 400); }
  await c.close();
    rowAll["order" + when / 1e3] = row.order; rowAll["pressed" + when / 1e3] = row.ready; if (row.stopped) rowAll["error" + when / 1e3] = row.stopped + " " + row.error;
  }
  for (const [key, at2, href, id] of [["early", 9_000, "/create", "lean-create-page"], ["later", 14_000, "/create", "lean-create-page"]]) {
    ({ c, p } = await open(origin, false));
    try { while ((await now(p)) < at2) await p.waitForTimeout(50); const s = await now(p); await p.locator(`nav[aria-label="Bottom tab bar"] a[href="${href}"]`).click(); await p.waitForFunction((t) => { const x = document.querySelector(`[data-testid="${t}"]`); return x && x.getClientRects().length; }, id, { timeout: 30_000, polling: 50 }); row[key] = (await now(p)) - s; } catch (e) { row[key + "Error"] = String(e).split("\n")[0].slice(0, 120); }
    await c.close(); }
  out.push(row); console.log(JSON.stringify(row));
}
await b.close();
const med = (a) => { const s = a.filter((x) => x != null).sort((x, y) => x - y); return s.length ? s[(s.length - 1) >> 1] : "-"; }, names = targets.map((t) => t.split("=")[0]);
const text = [`| a wallet's walk, middle of ${runs} | ${names.join(" | ")} |`, `|---|${names.map(() => "---|").join("")}`, ...KEYS.map((k) => `| ${k} | ${names.map((n) => { const v = out.filter((r) => r.name === n).map((r) => r[k]); return `${med(v)} [${v.join(" ")}]`; }).join(" | ")} |`)].join("\n");
console.log(text); if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + "\n\n");
