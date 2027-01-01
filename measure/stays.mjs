// node stays.mjs <appDir> <runs> name=origin ... : a visitor with a stand-in wallet (it signs nothing) on the slow phone, with a page file that was old when it came (FILE_AGE). Connects as soon as that can be pressed, opens the
// order sheet, types 20, then only looks for 15 s. shut = the order sheet was not on the screen any more (ms from the start; "-" = it stayed), kept = what stands in the amount at the end, late = from connected to the open sheet.
import { createRequire } from "module"; import fs from "fs";
const [, , dir, runs, ...targets] = process.argv, rq = createRequire(dir + "/"), { chromium } = rq("@playwright/test"), { PublicKey } = rq("@solana/web3.js");
const WHO = process.env.WHO ?? "FG2kBWPgqvmwG6kGuUYV5Butcr8FHMGtKrbUcutHvb42", PATH = "/trade/54Zepkt7yby91JVB6kyyPswpvjt8FFQaEfpmfhwvHHqC", KEYS = ["canConnect", "connected", "sheet", "late", "shut", "kept"];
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
  const name = t.slice(0, t.indexOf("=")), origin = t.slice(t.indexOf("=") + 1), row = { run, name }; let c; try { let p; ({ c, p } = await open(origin, true)); const now = () => p.evaluate(() => Math.round(performance.now()));
    const mine = (a) => [...document.querySelectorAll("button")].some((x) => (x.getAttribute("aria-label") || "").includes(a));
    await p.waitForFunction(() => { const x = document.querySelector('[data-testid="wallet-connect"]'); return x && !x.disabled && Object.keys(x).some((k) => k.startsWith("__reactProps")); }, null, { timeout: 40_000, polling: 50 }); row.canConnect = await now();
    await p.locator('[data-testid="wallet-connect"]').first().click({ timeout: 10_000 });
    for (let i = 0; i < 200 && !(await p.evaluate(mine, WHO.slice(0, 4))); i++) { const pick = p.getByText("Test Wallet", { exact: false }).first(); if (await pick.isVisible().catch(() => false)) await pick.click({ timeout: 500 }).catch(() => {}); await p.waitForTimeout(50); }
    row.connected = await now(); await p.locator('[data-testid="phone-long"]').click({ timeout: 25_000 }); const box = p.locator('[data-testid="ticket-sheet"] input').first(); await box.waitFor({ state: "visible", timeout: 20_000 }); row.sheet = await now(); row.late = row.sheet - row.connected;
    await box.fill("20"); const end = Date.now() + 15_000; row.shut = "-"; while (Date.now() < end) { if (!(await box.isVisible().catch(() => false))) { row.shut = await now(); row.stood = await p.evaluate(() => [...document.querySelectorAll("[data-testid^=lean-look-market],[data-testid=lean-trade-loading],[data-testid=lean-updating]")].map((e) => e.dataset.testid).join()); break; } await p.waitForTimeout(50); }
    await p.waitForTimeout(row.shut === "-" ? 0 : 6_000); row.kept = (await box.isVisible().catch(() => false)) ? await box.inputValue() : "no sheet"; if (run === 0) { fs.mkdirSync("out", { recursive: true }); await p.screenshot({ path: `out/stays-${name}.png` }); } } catch (e) { row.error = String(e).split("\n")[0].slice(0, 160); }
  out.push(row); console.log(JSON.stringify(row)); await c?.close();
}
await b.close(); const names = targets.map((t) => t.split("=")[0]), text = [`| order sheet, each of ${runs} | ${names.join(" | ")} |`, `|---|${names.map(() => "---|").join("")}`, ...KEYS.map((k) => `| ${k} | ${names.map((n) => out.filter((r) => r.name === n).map((r) => r[k] ?? "?").join(" ")).join(" | ")} |`)].join("\n");
console.log(text); if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, text + "\n\n");
