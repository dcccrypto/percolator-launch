/** UX audit explorer: visit routes as a first-timer (fresh wallet), time to ready, screenshot, dump controls + visible text. */
import { dump } from "../e2e-v22-live/harness.mts";
import { openUx, connectUx, UX_BASE } from "./session.mts";
import fs from "node:fs";
const flow = process.argv[2]; const routes = process.argv.slice(3);
const mobile = process.env.MOBILE === "1";
const s = await openUx(flow, { keypair: process.env.E2E_KEYPAIR, mobile });
const { page } = s;
const txt = async () => (await page.locator("main").innerText().catch(() => page.locator("body").innerText())).replace(/\n{2,}/g, "\n").slice(0, 3500);
try {
  for (const r of routes) {
    if (r === "CONNECT") { const t0 = Date.now(); try { s.note(`connect ok ${await connectUx(s)} ms`); } catch (e) { s.note(`connect FAIL ${String(e).slice(0, 300)}`); } await s.shot("connected"); continue; }
    const t0 = Date.now();
    await page.goto(new URL(r, UX_BASE).toString(), { waitUntil: "domcontentloaded" });
    const dcl = Date.now() - t0;
    await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
    const idle = Date.now() - t0;
    await page.waitForTimeout(1500);
    const name = r.replace(/[^a-z0-9]+/gi, "_").slice(0, 40) || "root";
    await s.shot(name);
    await page.screenshot({ path: `${process.env.E2E_OUT}/${flow}-${name}-full.png`, fullPage: true });
    s.note(`ROUTE ${r} dcl=${dcl}ms idle=${idle}ms`);
    console.log(`==== ${r} text ====\n${await txt()}\n==== controls ====\n${(await dump(page, "body")).split("\n").slice(0, 80).join("\n")}`);
  }
} catch (e) { s.note(`FAIL ${String(e).slice(0, 500)}`); await s.shot("fail"); } finally {
  s.note(`errors: ${s.events.filter((x) => /pageerror|console.error/.test(x)).slice(0, 15).join("\n").slice(0, 3000)}`);
  await s.close();
}
