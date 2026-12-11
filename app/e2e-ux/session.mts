/**
 * UX audit / golden-path session: the v2.2 live harness wallet (Wallet Standard, signs in Node with a throwaway
 * devnet key), opened on a local production build reached as http://perf.test:<port> (host-mapped to 127.0.0.1)
 * because /api/rpc refuses a localhost Origin in production builds but accepts a same-origin one.
 */
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { installTestWallet, loadKeypair, OUT_DIR, BASE_URL, WALLET_NAME, type Session } from "../e2e-v22-live/harness.mts";

export const UX_BASE = process.env.UX_BASE_URL ?? BASE_URL;
const host = new URL(UX_BASE).hostname;
if (!["perf.test", "localhost", "127.0.0.1", "percolator-v22-preview.vercel.app"].includes(host)) throw new Error(`refusing target ${UX_BASE}`);

export async function openUx(flow: string, opts: { keypair?: string; mobile?: boolean } = {}): Promise<Session & { t0: number; mark: (label: string) => number; marks: Array<[string, number]> }> {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const kp = loadKeypair(opts.keypair);
  const browser = await chromium.launch({ headless: process.env.E2E_HEADED !== "1", args: host === "perf.test" ? ["--host-resolver-rules=MAP perf.test 127.0.0.1", `--unsafely-treat-insecure-origin-as-secure=${new URL(UX_BASE).origin}`] : [] });
  const ctx = await browser.newContext(opts.mobile ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const events: string[] = [];
  const note = (s: string) => { const l = `${new Date().toISOString()} ${s}`; events.push(l); console.log(`[${flow}] ${s}`); };
  page.on("console", (m) => { if (m.type() === "error") events.push(`console.error: ${m.text().slice(0, 400)}`); });
  page.on("pageerror", (e) => events.push(`pageerror: ${String(e).slice(0, 400)}`));
  await page.addInitScript("globalThis.__name = globalThis.__name || ((f) => f);");
  // http://perf.test is not a secure context, so crypto.subtle is undefined there (the deployed app is https). Test
  // harness only: back crypto.subtle.digest with Node's hash so the create flow can hash like it does on https.
  if (host === "perf.test") {
    await page.exposeFunction("__uxDigest", (alg: string, b64: string) => { const h = alg.replace("-", "").toLowerCase(); return createHash(h).update(Buffer.from(b64, "base64")).digest("base64"); });
    await page.addInitScript(`(() => { if (globalThis.crypto && !crypto.subtle) { const b64 = (u) => { let s = ""; for (const c of u) s += String.fromCharCode(c); return btoa(s); };
      const subtle = { digest: async (alg, data) => { const name = typeof alg === "string" ? alg : alg.name; const u = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        const out = await window.__uxDigest(name, b64(u)); return Uint8Array.from(atob(out), (c) => c.charCodeAt(0)).buffer; } };
      Object.defineProperty(crypto, "subtle", { value: subtle, configurable: true }); } })();`);
  }
  const log = await installTestWallet(page, kp);
  let n = 0;
  const shot = async (name: string) => { const f = path.join(OUT_DIR, `${flow}-${String(++n).padStart(2, "0")}-${name}.png`); await page.screenshot({ path: f }); return f; };
  const t0 = Date.now(); const marks: Array<[string, number]> = [];
  const mark = (label: string) => { const ms = Date.now() - t0; marks.push([label, ms]); note(`MARK ${label} +${ms}ms`); return ms; };
  const close = async () => { fs.writeFileSync(path.join(OUT_DIR, `${flow}-log.json`), JSON.stringify({ wallet: kp.publicKey.toBase58(), base: UX_BASE, marks, prompts: log, events }, null, 2)); await browser.close(); };
  return { browser, ctx, page, kp, log, events, shot, note, close, t0, mark, marks };
}

/** Connect through the header button and the app's wallet picker; never clicks a real wallet. Returns ms. */
export async function connectUx(s: Session): Promise<number> {
  const { page } = s; const t = Date.now();
  const btn = page.getByTestId("wallet-connect").first();
  await btn.waitFor({ state: "visible", timeout: 30_000 });
  await btn.click();
  const choice = page.getByRole("button", { name: new RegExp(WALLET_NAME, "i") }).or(page.getByRole("menuitem", { name: new RegExp(WALLET_NAME, "i") }));
  await choice.first().click({ timeout: 10_000 });
  await page.getByText(new RegExp(s.kp.publicKey.toBase58().slice(0, 4))).first().waitFor({ timeout: 20_000 });
  return Date.now() - t;
}
