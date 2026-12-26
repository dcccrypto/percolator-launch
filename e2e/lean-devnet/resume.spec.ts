/**
 * An interrupted launch, on devnet, with a fresh wallet: (1) the second approval is declined, (2) the page is reloaded and the launch finished, but the
 * liquidity transaction cannot be sent, (3) reloaded again and finished. It must end as ONE market, open, with the liquidity paid once.
 */
import { test, expect, type Page } from "@playwright/test";
import { Connection, Keypair, PublicKey, Transaction, VersionedTransaction } from "@solana/web3.js";
import fs from "node:fs";
import path from "node:path";
import { installWallet, Signer } from "./wallet";
import { localFunds } from "./local-faucet";

const OUT = process.env.LEAN_E2E_OUT || path.join(process.cwd(), "lean-devnet-out");
const conn = new Connection(process.env.LEAN_E2E_RPC || "https://api.devnet.solana.com", "confirmed");
fs.mkdirSync(path.join(OUT, "shots"), { recursive: true });
const kp = Keypair.generate(), signer = new Signer(kp);
const errors: string[] = [];
let n = 0;
const shot = (page: Page, name: string) => page.screenshot({ path: path.join(OUT, "shots", `resume-${++n}-${name}.png`), fullPage: true });
let ata: PublicKey | null = null;
let reader: Page | null = null;
/** the wallet's test USDC: one cheap account read through the app's own RPC route, as the page reads it; asked again when the network is busy; 0 before the account exists */
const usdc = async (): Promise<number> => {
  for (let i = 0; ; i++) {
    try {
      const data = await reader!.evaluate(async (a) => {
        const r = await fetch("/api/rpc", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [a, { encoding: "base64", commitment: "confirmed" }] }) });
        const j = (await r.json()) as { result?: { value: { data: [string, string] } | null }; error?: unknown };
        if (!r.ok || !j.result) throw new Error(`rpc ${r.status} ${JSON.stringify(j.error)}`);
        return j.result.value ? j.result.value.data[0] : null;
      }, ata!.toBase58());
      return data ? Number(Buffer.from(data, "base64").readBigUInt64LE(64)) / 1e6 : 0;
    } catch (e) { if (i >= 8) throw e; await new Promise((r) => setTimeout(r, 3000)); }
  }
};
/** instructions of the raw transaction in a sendTransaction call */
const size = (b64: string): number => { const raw = Buffer.from(b64, "base64"); try { return VersionedTransaction.deserialize(raw).message.compiledInstructions.length; } catch { return Transaction.from(raw).instructions.length; } };

test("an interrupted launch is finished from the create page, once", async ({ browser, baseURL }) => {
  const ctx = await browser.newContext();
  await installWallet(ctx, signer);
  const page = await ctx.newPage();
  page.setDefaultTimeout(60_000); reader = page;
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
  let first = true;
  const connect = async () => {
    await page.goto(`${baseURL}/create`, { waitUntil: "domcontentloaded" });
    await page.getByTestId("launcher-panel").waitFor({ timeout: 120_000 });
    // after a reload the app reconnects the wallet by itself
    if (!(await page.getByTestId("launcher-submit").waitFor({ timeout: first ? 3_000 : 60_000 }).then(() => true, () => false))) {
      await page.getByTestId("wallet-connect").first().click();
      await page.getByRole("button", { name: /Journey Wallet/ }).first().click();
    }
    first = false;
    await expect(page.getByTestId("launcher-submit")).toBeVisible({ timeout: 60_000 });
  };
  await connect();
  // read in the page: the same file the app uses, wherever its host name points
  const mint = new PublicKey(await page.evaluate(async () => ((await (await fetch("/lean-deployment.json")).json()) as { singletons: { quoteMint: string } }).singletons.quoteMint));
  ata = PublicKey.findProgramAddressSync([kp.publicKey.toBuffer(), new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA").toBuffer(), mint.toBuffer()], new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"))[0];
  if (await localFunds(conn, kp.publicKey, mint)) await connect(); else await page.getByTestId("lean-faucet").click();
  await expect.poll(usdc, { timeout: 120_000, intervals: [4000] }).toBeGreaterThan(2000);
  const start = await usdc();

  // 1: market created, second approval declined
  await page.getByTestId("launcher-feed-BTC").click();
  await expect(page.getByTestId("launcher-submit")).toBeEnabled({ timeout: 240_000 });
  await page.getByTestId("launcher-submit").click();
  await expect.poll(() => signer.approvals, { timeout: 60_000 }).toBe(1);
  signer.declineNext = true;
  await expect(page.getByTestId("launcher-error")).toBeVisible({ timeout: 120_000 });
  await shot(page, "declined");
  expect(await usdc()).toBe(start);

  // 2: reload, finish the launch, but the last transaction never leaves the browser
  await connect();
  let blocked = 0; const sent: number[] = [];
  const cut = async (route: import("@playwright/test").Route) => {
    const body = route.request().postData() ?? "";
    if (!body.includes('"sendTransaction"')) return route.continue();
    const calls = [JSON.parse(body)].flat().filter((c: { method: string }) => c.method === "sendTransaction");
    const key = (c: unknown) => { const raw = (c as { params: [string] }).params[0]; return size(raw) * 10_000 + raw.length; };
    // the first transaction (price feed) goes through, also when it is sent again; the one after it (liquidity) does not
    if (sent.length && calls.some((c) => key(c) !== sent[0])) { blocked++; return route.abort(); }
    for (const c of calls) sent.push(key(c));
    return route.continue();
  };
  await page.route("**/api/rpc**", cut);
  await expect(page.getByTestId("launcher-resume")).toBeEnabled({ timeout: 240_000 });
  await page.getByTestId("launcher-resume").click();
  await expect(page.getByTestId("launcher-error")).toBeVisible({ timeout: 240_000 });
  await shot(page, "liquidity-cut");
  expect(blocked).toBeGreaterThan(0);
  expect(await usdc()).toBe(start);

  // 3: reload, the page offers this market itself
  await page.unroute("**/api/rpc**", cut);
  await connect();
  const card = page.locator('[data-testid^="launcher-unfinished-"]');
  await expect(card).toHaveCount(1, { timeout: 240_000 });
  const market = ((await card.getAttribute("data-testid")) ?? "").replace("launcher-unfinished-", "");
  await shot(page, "offered-again");
  await page.getByTestId("launcher-finish-opening").click();
  await expect(page.getByTestId("launcher-done")).toHaveAttribute("data-market", market, { timeout: 240_000 });
  await shot(page, "open");
  await expect.poll(usdc, { timeout: 240_000, intervals: [4000] }).toBe(start - 1000); // a read may wait for the shared RPC budget
  console.log(`OK   resumed ${market}: approvals ${signer.approvals} (1 declined), liquidity send cut ${blocked} time(s), USDC ${start} -> ${await usdc()}`);
  fs.writeFileSync(path.join(OUT, "resume.json"), JSON.stringify({ market, approvals: signer.approvals, blocked, start, end: await usdc(), errors, log: signer.log }, null, 1));
  expect(errors).toEqual([]);
});
