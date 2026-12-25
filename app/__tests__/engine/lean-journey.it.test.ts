// @vitest-environment node
/**
 * Lean journey, through the app's engine adapter + flows (NOT through the SDK directly): connect (test wallet) ->
 * markets -> deposit (account created in the same tx) -> open -> position + PnL -> close -> withdraw -> close account
 * -> LP vault deposit / queued withdrawal / refusal before the delay / withdrawal after it.
 *
 * Needs a live local validator that runs the pinned Lean deployment: skipped unless LEAN_IT_RPC / LEAN_IT_MANIFEST /
 * LEAN_IT_FUNDER are set. Run it with ~/leanmig/work/lean-app-it/it-stack.sh serve pnpm vitest run __tests__/engine/lean-journey.it.test.ts
 * (deploys Toly's d8dee78 stack on a private surfpool, starts his price driver, runs this, tears down).
 */
import { describe, it, expect, beforeAll, vi } from "vitest";
import { readFileSync, appendFileSync } from "node:fs";
import { execSync } from "node:child_process";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import { sendIxs } from "@percolator/lean";
import { createEngineAdapter } from "@/lib/engine/loader";
import { __setEngineForTest } from "@/lib/engine/config";
import {
  depositFlow, closeFlow, withdrawFlow, closeAccountFlow, vaultDepositFlow, vaultRequestWithdrawFlow, vaultWithdrawFlow,
  type FlowDeps,
} from "@/lib/engine/flows";
import { EngineRefusal } from "@/lib/engine/send";
import { rateLimitRetryFetch } from "@/lib/engine/rpc";
import type { LeanAdapter } from "@/lib/engine/lean";
import type { EngineAdapter } from "@/lib/engine/types";

const RPC = process.env.LEAN_IT_RPC, MANIFEST = process.env.LEAN_IT_MANIFEST, FUNDER = process.env.LEAN_IT_FUNDER;
const enabled = !!(RPC && MANIFEST && FUNDER);
const OBS = process.env.LEAN_IT_OBS;
const note = (s: string) => { if (OBS) appendFileSync(OBS, `${s}\n`); };
const usd = (n: number) => BigInt(Math.round(n * 1e6));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const retry = async <T,>(fn: () => Promise<T>, n = 6): Promise<T> => { // public devnet: "Blockhash not found" / dropped sockets before anything landed
  for (let i = 1; ; i++) { try { return await fn(); } catch (e) { if (i >= n || !/blockhash|fetch failed|429|timed? ?out|socket/i.test(String(e))) throw e; await new Promise((r) => setTimeout(r, 2000 * i)); } }
};

describe.skipIf(!enabled)("lean journey through lib/engine (local surfpool + deployed d8dee78 stack)", () => {
  beforeAll(() => { vi.stubEnv("NEXT_PUBLIC_LEAN_CLUSTER", "local"); }); // a loopback validator: the cluster guard (lib/engine/cluster.ts) must be told
  let conn: Connection, adapter: EngineAdapter, funder: Keypair, deps: FlowDeps, userToken: PublicKey;
  const user = Keypair.generate();
  const balance = async () => BigInt((await conn.getTokenAccountBalance(userToken, "confirmed")).value.amount);
  const signed: string[] = [];
  // a wallet like the app's WalletApi: the wallet signs, the flow adds fresh-account keypairs afterwards (sendTx order)
  const wallet = {
    publicKey: user.publicKey,
    signTransaction: async (tx: Transaction) => { tx.partialSign(user); signed.push(tx.instructions.map((i) => i.programId.toBase58().slice(0, 4)).join(",")); return tx; },
  };

  /** the app has no open of its own on the matcher: the position the close steps need is opened with the SDK client */
  const open = async (symbol: string, side: "long" | "short", notional: bigint, mark: bigint) => {
    const account = (await adapter.findAccount(user.publicKey))!.address;
    await retry(async () => sendIxs(conn, user, await (adapter as LeanAdapter).client.openPosition({ portfolio: account, taker: user.publicKey, symbol, side, qty: (notional * 1_000_000n) / mark })));
  };

  beforeAll(async () => {
    __setEngineForTest("lean");
    conn = new Connection(RPC!, { commitment: "confirmed", fetch: rateLimitRetryFetch() });
    funder = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(FUNDER!, "utf8"))));
    adapter = await createEngineAdapter(conn, JSON.parse(readFileSync(MANIFEST!, "utf8")));
    deps = { adapter, connection: conn, wallet };
    await retry(() => sendIxs(conn, funder, [SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: user.publicKey, lamports: Math.round(Number(process.env.LEAN_IT_USER_SOL ?? "1") * LAMPORTS_PER_SOL) })]));
    const info = await adapter.info();
    userToken = (await retry(() => getOrCreateAssociatedTokenAccount(conn, funder, info.quoteMint, user.publicKey))).address;
    await retry(() => mintTo(conn, funder, info.quoteMint, userToken, funder, 500_000_000n));
  });

  it("J1 connect + markets: the adapter is lean, both markets are active with a live mark and a fresh oracle", async () => {
    expect(adapter.kind).toBe("lean");
    expect(adapter.capabilities).toMatchObject({ listMarkets: true, trade: true, lpVault: true, createMarket: false, legacyHooks: false });
    expect((await adapter.info()).quoteDecimals).toBe(6);
    const ms = await adapter.getMarkets();
    expect(ms.map((m) => m.symbol).sort()).toEqual(["BTC", "ETH"]);
    for (const m of ms) { expect(m.status).toBe("active"); expect(m.markPrice).toBeGreaterThan(0n); expect(m.oracleAgeSlots! <= m.maxStalenessSlots).toBe(true); }
    expect(await adapter.findAccount(user.publicKey)).toBeNull();
  });

  it("J2 deposit $100: the account is created AND funded in ONE wallet prompt; capital == $100 and the wallet paid it", async () => {
    const before = await balance(), prompts0 = signed.length;
    const r = await depositFlow(deps, usd(100));
    expect(r.created).toBe(true);
    expect(signed.length - prompts0).toBe(1);
    const acct = (await adapter.findAccount(user.publicKey))!;
    expect(acct.address.equals(r.account)).toBe(true);
    expect(acct.capital).toBe(usd(100));
    expect(acct.positions).toHaveLength(0);
    expect(before - (await balance())).toBe(usd(100));
    // second deposit goes to the SAME account (no second portfolio)
    const r2 = await depositFlow(deps, usd(1));
    expect(r2.created).toBe(false);
    expect(r2.account.equals(r.account)).toBe(true);
    expect((await adapter.getAccount(r.account))!.capital).toBe(usd(101));
  });

  it("J3 open a ~$20 ETH long: position shows with side, size, notional ~ $20 and a PnL field; capital shrinks only by fees/margin", async () => {
    const mk = (await adapter.getMarkets()).find((m) => m.symbol === "ETH")!;
    await open("ETH", "long", usd(20), mk.markPrice);
    const acct = (await adapter.findAccount(user.publicKey))!;
    const p = acct.positions.find((x) => x.symbol === "ETH")!;
    expect(p.side).toBe("long");
    expect(p.notional).toBeGreaterThan(usd(18));
    expect(p.notional).toBeLessThan(usd(22));
    expect(typeof p.pnl).toBe("bigint");
    expect(acct.equity).toBeGreaterThan(usd(95)); // $101 less entry fee / spread
    expect(acct.equity).toBeLessThan(usd(102));
    expect(acct.totalMaintenanceMargin).toBeGreaterThan(0n);
  });

  it("J4 a SHORT BTC position gains when the oracle moves down (PnL sign + size shown), and the PnL shown matches what the close pays", async () => {
    const mk = (await adapter.getMarkets()).find((m) => m.symbol === "BTC")!;
    await open("BTC", "short", usd(20), mk.markPrice);
    let acct = (await adapter.findAccount(user.publicKey))!;
    const btc0 = acct.positions.find((x) => x.symbol === "BTC")!;
    expect(btc0.side).toBe("short");
    // the bed's `goto` takes percentages from the deployment's INITIAL prices; a persistent (devnet) stack is not at 0%, so move
    // BTC 1% below wherever it is now: {BTC_PCT} / {ETH_PCT} in LEAN_IT_BED_CMD are filled from the live marks.
    const mks = await adapter.getMarkets(), initOf: Record<string, number> = { BTC: Number(process.env.LEAN_IT_BTC_INIT ?? 50000), ETH: Number(process.env.LEAN_IT_ETH_INIT ?? 1500) };
    const pct = (sym: string, factor: number) => ((Number(mks.find((m) => m.symbol === sym)!.markPrice) / 1e6) * factor / initOf[sym] * 100 - 100).toFixed(2);
    const cmd = process.env.LEAN_IT_BED_CMD?.replace("{BTC_PCT}", pct("BTC", 0.99)).replace("{ETH_PCT}", pct("ETH", 1));
    if (cmd) {
      for (let a = 1; ; a++) { try { execSync(cmd, { stdio: "inherit", env: process.env, timeout: 600_000 }); break; } catch (e) { if (a >= 4) throw e; await sleep(5000); } } // upstream's price driver: BTC -1.00% (adapter cranks under the core's clamp)
      // read after a RefreshLeg-free view: unsettled PnL is computed from the market's cumulative K
      acct = (await adapter.findAccount(user.publicKey))!;
      const btc = acct.positions.find((x) => x.symbol === "BTC")!;
      note(`J4 BTC short pnl ${btc0.pnl} -> ${btc.pnl}; mark moved`);
      expect(btc.unsettledPnl).toBeGreaterThan(btc0.unsettledPnl);
      expect(btc.pnl).toBeGreaterThan(0n);
    }
  });

  it("J5 close both positions (multi-fill if clamped); positions are gone and closed-leg PnL is settled into capital", async () => {
    const equityBefore = (await adapter.findAccount(user.publicKey))!.equity;
    await closeFlow(deps, { marketId: "ETH" });
    const r = await closeFlow(deps, { marketId: "BTC" });
    expect(r.account.positions).toHaveLength(0);
    note(`J5 equity before close ${equityBefore}, capital after ${r.account.capital}`);
    const tol = usd(2); // two round trips of ~$20: spread + fees
    expect(r.account.capital > equityBefore - tol && r.account.capital < equityBefore + tol).toBe(true);
  });

  it("J6 withdraw everything: the wallet receives exactly the capital shown; then the empty account closes and returns its rent", async () => {
    const acct = (await adapter.findAccount(user.publicKey))!;
    const before = await balance();
    const w = await withdrawFlow(deps);
    expect((await balance()) - before).toBe(acct.capital);
    expect(w.account.capital).toBe(0n);
    await closeAccountFlow(deps);
    expect(await adapter.findAccount(user.publicKey)).toBeNull();
  });

  it("J7 LP vault: deposit $10, queue the withdrawal, an early withdrawal is REFUSED with a named error, after the delay it pays ~$10", async () => {
    const v0 = await adapter.getVault(user.publicKey);
    expect(v0).not.toBeNull();
    expect(v0!.receipt).toBeNull();
    await vaultDepositFlow(deps, usd(10));
    const v1 = (await adapter.getVault(user.publicKey))!;
    expect(v1.receipt!.shares).toBeGreaterThan(0n);
    expect(v1.totalShares - v0!.totalShares).toBe(v1.receipt!.shares);
    expect(v1.receipt!.value).toBeGreaterThan(usd(9.9));
    await vaultRequestWithdrawFlow(deps);
    const v2 = (await adapter.getVault(user.publicKey))!;
    expect(v2.receipt!.pendingWithdrawShares).toBe(v2.receipt!.shares);
    const err = await vaultWithdrawFlow(deps).then(() => null, (e) => e);
    expect(err).toBeInstanceOf(EngineRefusal);
    note(`J7 early vault withdraw refused: ${(err as EngineRefusal).message}`);
    expect((err as EngineRefusal).message).toMatch(/vault\./i); // decoded by the program that raised it (501 is the vault lockup, not the insurance module's code)
    expect((err as EngineRefusal).message).not.toMatch(/ins\./);
    for (;;) { const s = BigInt(await conn.getSlot("confirmed")); if (s >= v2.receipt!.withdrawUnlockSlot) break; await sleep(2000); }
    const before = await balance();
    await vaultWithdrawFlow(deps);
    const got = (await balance()) - before;
    expect(got).toBeGreaterThan(usd(9.9));
    expect(got).toBeLessThan(usd(10.2));
  });
});
