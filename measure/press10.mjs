// node press10.mjs <dir that resolves playwright> name=live|name=<local https port> ... : timed presses of Buy on a devnet market, a new test wallet for each target, taken in turn.
// Env: N (presses that add to a position), F (presses from nothing: close all first), STATE (folder of the wallets), OUT (jsonl), MARKET, WAIT (ms between the last key typed and the press), THINK (ms the wallet takes)
// A target with a port is the same site address, answered by that port: the page, its requests and its sockets are those of the site.
import { createRequire } from "module"; import fs from "fs"; import crypto from "crypto";
const [, , dir, ...targets] = process.argv, { chromium } = createRequire(dir + "/")("playwright");
const N = +(process.env.N ?? 10), F = +(process.env.F ?? 3), STATE = process.env.STATE ?? "state", OUT = process.env.OUT ?? "press.jsonl", WAIT = +(process.env.WAIT ?? 1000), THINK = +(process.env.THINK ?? 0), MARKET = process.env.MARKET ?? "54Zepkt7yby91JVB6kyyPswpvjt8FFQaEfpmfhwvHHqC", SITE = "https://devnet.percolator.trade";
const A = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz", sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b58 = (b) => { let n = 0n; for (const x of b) n = n * 256n + BigInt(x); let s = ""; while (n) { s = A[Number(n % 58n)] + s; n /= 58n; } for (const x of b) { if (x) break; s = "1" + s; } return s; };
const put = (o) => { fs.appendFileSync(OUT, JSON.stringify(o) + "\n"); };
function walletOf(name) {
  const f = `${STATE}/${name}.der`; fs.mkdirSync(STATE, { recursive: true, mode: 0o700 });
  if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.generateKeyPairSync("ed25519").privateKey.export({ format: "der", type: "pkcs8" }), { mode: 0o600 });
  const priv = crypto.createPrivateKey({ key: fs.readFileSync(f), format: "der", type: "pkcs8" }), pub = Buffer.from(crypto.createPublicKey(priv).export({ format: "der", type: "spki" }).subarray(-32));
  return { priv, pub, address: b58(pub) };
}
const cu16 = (b, o) => { let n = 0, s = 0; for (;;) { const x = b[o++]; n |= (x & 0x7f) << s; if (!(x & 0x80)) return [n, o]; s += 7; } };
function sign(w, bytes) { const b = Buffer.from(bytes), [n, o] = cu16(b, 0), msg = b.subarray(o + 64 * n); let p = msg[0] & 0x80 ? 1 : 0; const req = msg[p]; p += 3; const [, k] = cu16(msg, p);
  for (let i = 0; i < req; i++) if (msg.subarray(k + 32 * i, k + 32 * i + 32).equals(w.pub)) { crypto.sign(null, msg, w.priv).copy(b, o + 64 * i); return [...b]; } throw new Error("not a signer"); }
/** what the page is wrapped in: a wallet that signs at once (or after THINK), and a clock on every request and every message to the order servers */
function inPage({ address, pub, think }) {
  window.__marks = []; window.__mark = (k, v) => window.__marks.push([k, Date.now(), v ?? ""]);
  const chains = ["solana:devnet"], account = { address, publicKey: new Uint8Array(pub), chains, features: ["solana:signTransaction", "solana:signMessage"] }, listeners = []; let accounts = [];
  const emit = () => listeners.forEach((l) => l({ accounts }));
  const wallet = { version: "1.0.0", name: "Test Wallet", chains, get accounts() { return accounts; }, icon: "data:image/svg+xml;base64," + btoa('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#888"/></svg>'),
    features: {
      "standard:connect": { version: "1.0.0", connect: async (o) => { if (o?.silent && !localStorage.getItem("__tw")) return { accounts: [] }; localStorage.setItem("__tw", "1"); accounts = [account]; emit(); return { accounts }; } },
      "standard:disconnect": { version: "1.0.0", disconnect: async () => { localStorage.removeItem("__tw"); accounts = []; emit(); } },
      "standard:events": { version: "1.0.0", on: (e, l) => { listeners.push(l); return () => listeners.splice(listeners.indexOf(l), 1); } },
      "solana:signTransaction": { version: "1.0.0", supportedTransactionVersions: new Set(["legacy", 0]), signTransaction: async (...is) => { window.__mark("wallet-ask"); const out = []; for (const i of is) out.push({ signedTransaction: new Uint8Array(await window.__sign([...i.transaction])) }); if (think) await new Promise((r) => setTimeout(r, think)); window.__mark("wallet-done"); return out; } },
      "solana:signMessage": { version: "1.0.0", signMessage: async () => { throw new Error("no"); } },
    } };
  const reg = ({ register }) => register(wallet); window.addEventListener("wallet-standard:app-ready", (e) => reg(e.detail)); window.dispatchEvent(new CustomEvent("wallet-standard:register-wallet", { detail: reg }));
  const f0 = window.fetch; window.fetch = async (...a) => {
    const u = String(a[0]?.url ?? a[0]); if (!u.includes("/api/rpc")) return f0(...a);
    let m = "?"; try { const j = JSON.parse(a[1].body); m = (Array.isArray(j) ? j : [j]).map((x) => x.method + (x.params?.[1]?.minContextSlot ? "@" : "")).join("+"); } catch {}
    const at = Date.now(); try { const r = await f0(...a); const c = r.clone(); c.text().then((t) => window.__marks.push(["rpc", at, m, Date.now() - at, r.status, m === "getSignatureStatuses" ? (t.match(/"confirmationStatus":"(\w+)"/)?.[1] ?? "none") : ""])); return r; } catch (e) { window.__marks.push(["rpc", at, m, Date.now() - at, "failed", ""]); throw e; } };
  const S = WebSocket.prototype.send; WebSocket.prototype.send = function (x) { if (typeof x === "string" && x.includes('"t":"order"')) { window.__mark("order-out", this.url); if (!this.__heard) { this.__heard = true; this.addEventListener("message", (e) => { const s = String(e.data), t = s.match(/"t":"(no|sent|done|failed)"/)?.[1]; if (t) window.__mark("server-" + t, s.slice(0, 600)); }); } } return S.call(this, x); };
  document.addEventListener("click", (e) => { const b = e.target.closest?.("button,[role=button]"); if (b) window.__mark("click", (b.dataset.testid || "") + " " + b.innerText.trim().replace(/\s+/g, " ").slice(0, 60)); }, true);
  let last = ""; const look = () => { const s = [...document.querySelectorAll("[data-testid=seat-status]")].at(-1), k = s ? (s.dataset.stage || s.dataset.kind) + "|" + s.innerText.replace(/\s+/g, " ").slice(0, 160) : ""; if (k !== last) { last = k; if (s) window.__mark("st:" + (s.dataset.stage || s.dataset.kind), s.innerText.replace(/\s+/g, " ").slice(0, 160)); }
    const t = [...document.querySelectorAll("[role=status],[role=alert],[data-sonner-toast]")].map((x) => x.innerText?.trim().replace(/\s+/g, " ")).filter((x) => x && /\bIn \d/.test(x)).at(-1); if (t && t !== window.__toast) { window.__toast = t; window.__mark("toast", t.slice(0, 200)); } };
  const on = () => new MutationObserver(look).observe(document, { subtree: true, childList: true, attributes: true, characterData: true }); document.documentElement ? on() : addEventListener("DOMContentLoaded", on);
}
async function faucet(w) { // as a visitor's page asks for it
  const j = async (u, o) => { const r = await fetch(SITE + u, { ...o, headers: { "content-type": "application/json", origin: SITE, referer: SITE + "/faucet" } }); return [r.status, await r.text()]; };
  const mint = process.env.MINT; const [s, t] = await j("/api/lean/faucet", { method: "POST", body: JSON.stringify({ wallet: w.address, mint }) }); return `${s} ${t.slice(0, 200)}`;
}
const desks = [];
for (const t of targets) {
  const [name, port] = t.split("="), w = walletOf(name); console.log(name, w.address); if (process.env.MINT) console.log("faucet", await faucet(w));
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}), args: port === "live" ? [] : [`--host-resolver-rules=MAP devnet.percolator.trade:443 127.0.0.1:${port}`] });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "en-US", ignoreHTTPSErrors: port !== "live", storageState: fs.existsSync(`${STATE}/${name}-storage.json`) ? `${STATE}/${name}-storage.json` : undefined });
  await ctx.exposeFunction("__sign", (b) => sign(w, b)); await ctx.addInitScript(inPage, { address: w.address, pub: [...w.pub], think: THINK });
  const page = await ctx.newPage(); page.on("pageerror", (e) => put({ name, ev: "pageerror", text: String(e).slice(0, 300) }));
  desks.push({ name, page, ctx, browser });
}
const shot = (d, k) => d.page.screenshot({ path: `${process.env.SHOTS ?? "."}/shot-${d.name}-${k}.png` }).catch(() => {});
async function openPage(d) {
  const p = d.page; await p.goto(`${SITE}/trade/${MARKET}`, { waitUntil: "domcontentloaded", timeout: 90_000 }); const box = p.locator("[data-testid=seat-money]").filter({ visible: true }).first();
  const c = p.getByRole("button", { name: /^Connect/i }).filter({ visible: true }).first(); await sleep(6000);
  if (await c.isVisible().catch(() => false)) { await c.click(); await p.getByText("Test Wallet").first().click({ timeout: 20_000 }).catch(() => {}); } await box.waitFor({ timeout: 90_000 }); await sleep(6000); await shot(d, "ready");
}
async function press(d, kind, n) {
  const p = d.page, box = p.locator("[data-testid=seat-money]").filter({ visible: true }).first(), btn = p.locator("[data-testid=seat-submit]").filter({ visible: true }).first();
  await box.fill("10"); const w0 = Date.now(); while (!(await btn.isEnabled().catch(() => false)) && Date.now() - w0 < 40_000) await sleep(50); const ready = Date.now() - w0; await sleep(WAIT);
  await p.evaluate(() => { window.__keep = window.__marks.slice(-60); window.__marks = []; window.__toast = ""; }); await btn.click(); const t0 = Date.now(); let m = [];
  while (Date.now() - t0 < 60_000) { m = await p.evaluate(() => window.__marks); const i = m.findIndex((x) => x[0] === "click"); if (i >= 0 && m.slice(i + 1).some((x) => x[0] === "st:confirmed" || x[0] === "st:bad")) break; await sleep(100); }
  await sleep(800); m = (await p.evaluate(() => window.__marks)).sort((a, b) => a[1] - b[1]); const c = m.find((x) => x[0] === "click")?.[1] ?? t0, at = (k, last) => { const v = m.filter((x) => x[0] === k && x[1] >= c), x = last ? v.at(-1) : v[0]; return x ? (x[1] - c) / 1000 : null; };
  const own = await p.evaluate(() => window.percolatorOrders?.at(-1) ?? null);
  const r = { ev: "press", name: d.name, kind, n, clock: new Date(c).toISOString(), ready, ask: at("wallet-ask"), signed: at("wallet-done", true), asks: m.filter((x) => x[0] === "wallet-ask").length, sent: at("order-out"), orders: m.filter((x) => x[0] === "order-out").length, filled: at("st:filled"), confirmed: at("st:confirmed"), bad: m.find((x) => x[0] === "st:bad")?.[2] ?? null, toast: m.filter((x) => x[0] === "toast").at(-1)?.[2] ?? null, own, before: await p.evaluate(() => window.__keep.filter((x) => x[0] === "rpc").length), marks: m.map((x) => [x[0], (x[1] - c) / 1000, ...x.slice(2)]) };
  put(r); console.log(JSON.stringify({ name: r.name, kind, n, ask: r.ask, signed: r.signed, sent: r.sent, filled: r.filled, confirmed: r.confirmed, own: r.own?.total, bad: r.bad })); if (r.bad || r.filled === null) await shot(d, `${kind}-${n}-bad`); return r;
}
async function closeAll(d, n) {
  const p = d.page; try { await p.locator("[data-testid=seat-open-close],[data-testid=lean-position-close]").filter({ visible: true }).first().click({ timeout: 20_000 }); await sleep(500);
    await p.locator("[data-testid=seat-close-100]").filter({ visible: true }).first().click({ timeout: 2_000 }).catch(() => {}); await p.locator("[data-testid=seat-close]").filter({ visible: true }).first().click({ timeout: 10_000 });
    await p.waitForFunction(() => window.__marks.some((x) => x[0] === "wallet-done"), null, { timeout: 40_000 }).catch(() => {}); await sleep(9000); await p.keyboard.press("Escape").catch(() => {}); await sleep(500); } catch (e) { console.log(d.name, "close", n, String(e).slice(0, 200)); await shot(d, `close-${n}`); }
}
for (const d of desks) await openPage(d);
/** one that the browser could not make is written down with a picture, and the others go on */
const go = (d, kind, n) => press(d, kind, n).catch(async (e) => { put({ ev: "stopped", name: d.name, kind, n, why: String(e).slice(0, 400), button: await d.page.locator("[data-testid=seat-submit]").filter({ visible: true }).first().innerText().catch(() => null) }); console.log(d.name, kind, n, "stopped", String(e).slice(0, 200)); await shot(d, `${kind}-${n}-stopped`); });
for (const d of desks) await go(d, "first", 0);
for (let n = 1; n <= N; n++) for (const d of n % 2 ? desks : [...desks].reverse()) { await go(d, "add", n); await sleep(2500); }
for (let n = 1; n <= F; n++) for (const d of desks) { await d.page.evaluate(() => { window.__marks = []; }); await closeAll(d, n); await go(d, "new", n); await sleep(2500); }
for (const d of desks) { await d.ctx.storageState({ path: `${STATE}/${d.name}-storage.json` }).catch(() => {}); await d.browser.close(); }
