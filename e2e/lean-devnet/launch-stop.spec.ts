/**
 * A launch whose page is closed in the middle: the same browser finds it again, finishes it, and the creator's money goes in once. LAUNCH_TOKEN = a mint whose price feed runs.
 * Closed after the first transaction there are only empty accounts; after the second there is a market with the creator's deposit in its loss buffer, and no price.
 */
import { expect, test } from "@playwright/test";
import { Keypair } from "@solana/web3.js";
import fs from "node:fs";
import path from "node:path";
import { installWallet, Signer } from "./wallet";

const OUT = process.env.LEAN_E2E_OUT!, TOKEN = process.env.LAUNCH_TOKEN!;
for (const [after, there] of [[1, "empty accounts"], [2, "a market without a price"]] as const) test(`a launch whose page is closed when there is ${there}, finished later`, async ({ context }) => {
  test.setTimeout(6 * 60_000); fs.mkdirSync(OUT, { recursive: true });
  const signer = new Signer(Keypair.generate());
  if (process.env.LEAN_E2E_KEYS) fs.writeFileSync(path.join(process.env.LEAN_E2E_KEYS, `${path.basename(OUT)}-${after}.json`), JSON.stringify([...signer.kp.secretKey]), { mode: 0o600 });
  fs.writeFileSync(path.join(OUT, `journey-${after}.json`), JSON.stringify({ wallet: signer.kp.publicKey.toBase58() }));
  await installWallet(context, signer);
  await context.addInitScript(() => { try { localStorage.setItem("walletName", localStorage.getItem("walletName") ?? JSON.stringify("Journey Wallet")); } catch { /* no storage on this page */ } });
  const a = await context.newPage(); await a.goto(`/create?mint=${TOKEN}`);
  await expect(a.getByTestId("launch-submit").first()).toBeVisible({ timeout: 90_000 }); await a.getByTestId("lean-faucet").first().click(); await expect(a.getByTestId("launch-submit").first()).toBeEnabled({ timeout: 60_000 });
  // a transaction that is sent again counts once; the one after `after` never leaves this page
  const sent = new Set<string>(); let next = () => {}; const cut = new Promise<void>((r) => { next = r; });
  await a.route("**/api/rpc**", async (r) => {
    const body = r.request().postData() ?? ""; if (!/"method":"sendTransaction"/.test(body)) return r.continue();
    const j = JSON.parse(body) as { method: string; params: [string] } | { method: string; params: [string] }[]; sent.add([j].flat().find((x) => x.method === "sendTransaction")!.params[0]);
    if (sent.size <= after) return r.continue();
    next(); return r.abort();
  });
  await a.getByTestId("launch-submit").first().click(); await cut; await a.close();
  console.log(`OK   page closed after transaction ${after}; wallet windows ${signer.approvals}`);
  const b = await context.newPage(); await b.goto(`/create?mint=${TOKEN}`); const finish = b.getByTestId("launch-finish").first();
  await expect(finish).toBeVisible({ timeout: 90_000 }); console.log(`OK   found again: ${(await b.locator('[data-testid^="launch-unfinished-"]').first().innerText()).replace(/\s+/g, " ").slice(0, 260)}`);
  const had = signer.approvals; await finish.click();
  await expect(b.locator('[data-testid="launch-done"], [data-testid="launch-error"]').first()).toBeVisible({ timeout: 120_000 }); await b.screenshot({ path: path.join(OUT, `end-${after}.png`), fullPage: true });
  expect(await b.getByTestId("launch-error").count()).toBe(0);
  console.log(`OK   finished; ${signer.approvals - had} more wallet windows; ${(await b.getByTestId("launch-done").innerText()).replace(/\s+/g, " ").slice(0, 200)}`);
  await b.goto("/portfolio"); await b.waitForTimeout(6_000); console.log(`MONEY ${(await b.locator("main").innerText()).replace(/\s+/g, " ").match(/Free in wallet \$[\d,.]+/)?.[0]}`);
  await b.goto("/my-markets"); await b.waitForTimeout(8_000); console.log(`MARKETS ${await b.locator('[data-testid^="lpw-full-"]').count()}`);
});
