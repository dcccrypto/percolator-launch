/** ux-1209 F1 check: a wallet with no SOL presses "Airdrop 2 SOL" in the Fund modal; record what it is told. */
import { openUx, connectUx, UX_BASE } from "./session.mts";
const s = await openUx(process.argv[2] ?? "sol-faucet", { keypair: process.env.E2E_KEYPAIR, mobile: process.env.MOBILE === "1" });
const { page } = s;
try {
  await page.goto(UX_BASE + "/trade", { waitUntil: "domcontentloaded" });
  await page.waitForURL(/\/trade\/[1-9A-HJ-NP-Za-km-z]{32,44}/, { timeout: 30_000 });
  await connectUx(s);
  const dlg = page.locator("[role=dialog]").filter({ hasText: /fund your account/i }).first();
  await dlg.waitFor({ timeout: 30_000 });
  const t = Date.now();
  await dlg.getByRole("button", { name: /^(get sol|airdrop 2 sol)$/i }).click();
  await dlg.getByTestId("faucet-web-sol").or(dlg.getByText(/SOL is on its way/i)).or(dlg.getByText(/^1$/).locator("xpath=..").getByText(/✓ Ready/)).first().waitFor({ timeout: 90_000 });
  s.note(`outcome after ${Date.now() - t}ms: ${(await dlg.innerText()).replace(/\s+/g, " ").slice(0, 700)}`);
  s.note(`copy-address button: ${await dlg.getByTestId("faucet-copy-address").isVisible().catch(() => false)}; web faucet link: ${await dlg.getByTestId("faucet-web-sol").getAttribute("href").catch(() => null)}`);
  await s.shot("sol-outcome");
} catch (e) { s.note(`FAIL ${String(e).slice(0, 400)}`); await s.shot("fail"); } finally { await s.close(); }
