/** Creator flow: /create wizard as a first-time creator. Each step: screenshot, visible text, time. LAUNCH=1 sends. */
import { dump, sigStatus, traceRpc } from "../e2e-v22-live/harness.mts";
import fs from "node:fs";
import { openUx, connectUx, UX_BASE } from "./session.mts";
const flow = process.argv[2] ?? "create"; const mint = process.argv[3] ?? "";
const s = await openUx(flow, { keypair: process.env.E2E_KEYPAIR, mobile: process.env.MOBILE === "1" });
const { page } = s; const LAUNCH = process.env.LAUNCH === "1";
const trace: string[] = []; if (process.env.TRACE === "1") await traceRpc(page, trace);
const mainText = async () => (await page.locator("main").innerText().catch(() => "")).replace(/\s*\n\s*/g, " | ").slice(0, 6000);
try {
  await page.goto(UX_BASE + "/", { waitUntil: "domcontentloaded" });
  const t0 = Date.now();
  await page.getByRole("link", { name: /launch a market/i }).first().click();
  await page.getByTestId("wizard-token-input").waitFor({ timeout: 30_000 }); s.note(`create page ready ${Date.now() - t0}ms`);
  await s.shot("create-landing"); s.note(`TEXT ${await mainText()}`);
  s.note(`connect ${await connectUx(s)}ms`); await page.waitForTimeout(1500);
  if (await page.locator("[role=dialog]").first().isVisible().catch(() => false)) { s.note(`dialog after connect: ${(await page.locator("[role=dialog]").first().innerText()).replace(/\s+/g, " ").slice(0, 200)}`); await page.keyboard.press("Escape"); }
  if (!mint && process.env.PICK === "1") {
    const pick = page.getByTestId("wizard-trending-pick").first();
    await pick.waitFor({ timeout: 20_000 }); s.note(`picked trending token ${await pick.textContent()}`); await s.shot("picks");
    const t1 = Date.now(); await pick.click();
    for (let k = 0; k < 30; k++) { await page.waitForTimeout(500); const st = await page.getByTestId("token-pool-status").getAttribute("data-state").catch(() => null); if (st) s.note(`  pool status +${Date.now() - t1}ms: ${st} "${await page.getByTestId("token-pool-status").textContent()}"`); if (st && st !== "checking") break; if (await page.getByText(/STEP 2 \/ 2/).isVisible().catch(() => false)) { s.note(`  auto-advanced to step 2 after ${Date.now() - t1}ms`); break; } }
  }
  if (mint) { const t1 = Date.now(); await page.getByTestId("wizard-token-input").fill(mint); await page.waitForTimeout(6000); s.note(`after mint paste (${Date.now() - t1}ms)`); }
  const skipModal = async () => { const sk = page.locator("[role=dialog]").getByRole("button", { name: /^skip$/i }); if (await sk.isVisible().catch(() => false)) { s.note("fund modal interrupted the wizard -> Skip"); await sk.click(); await page.waitForTimeout(500); } };
  for (let stepN = 1; stepN <= 8; stepN++) {
    await skipModal();
    await s.shot(`step${stepN}`); s.note(`STEP${stepN} TEXT ${await mainText()}`);
    console.log((await dump(page, "main")).split("\n").filter((l) => !/^div$|^button$/.test(l)).slice(0, 40).join("\n"));
    const launch = page.locator("[data-testid=wizard-launch], [data-testid=create-market-submit], [data-testid=launch-submit]").first();
    if (await launch.isVisible().catch(() => false)) {
      s.note(`launch button: "${await launch.textContent()}" enabled=${await launch.isEnabled()}`);
      if (!LAUNCH) break;
      await skipModal(); const n0 = s.log.length; const tl = Date.now(); await launch.click({ delay: 1500 });
      let last = "";
      for (let k = 0; k < 120; k++) {
        await page.waitForTimeout(2500);
        const st = (await mainText()).slice(0, 400);
        if (st !== last) { s.note(`t+${Date.now() - tl}ms prompts=${s.log.length - n0}: ${st}`); last = st; }
        if (await page.locator("[data-testid=launch-success], [data-testid*=launch-success]").first().isVisible().catch(() => false)) { s.note(`SUCCESS ${Date.now() - tl}ms`); break; }
        if (k % 8 === 0) await s.shot(`launch-${k}`);
      }
      await s.shot("after-launch");
      for (const e of s.log.slice(n0)) s.note(`prompt ixs=${e.ixCount} bytes=${e.bytes} ${e.sig ? JSON.stringify(await sigStatus(e.sig)) : ""}`);
      break;
    }
    const next = page.getByTestId("wizard-next");
    if (!(await next.isVisible().catch(() => false))) { s.note("no next button"); break; }
    if (!(await next.isEnabled())) { s.note(`next disabled at step ${stepN}`); break; }
    await skipModal(); await next.click(); await page.waitForTimeout(3000);
  }
} catch (e) { s.note(`FAIL ${String(e).slice(0, 500)}`); await s.shot("fail"); } finally { if (trace.length) fs.writeFileSync(`${process.env.E2E_OUT}/${process.argv[2]}-rpctrace.txt`, trace.join("\n")); await s.close(); }
