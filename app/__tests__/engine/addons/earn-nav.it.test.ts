// @vitest-environment node
/**
 * Earn with a REAL NAV move: a trader (app depositFlow + openFlow) takes the other side of the OracleAmm LP = Toly's PercolatorVault, so the
 * vault holds a leg; Toly's price driver (`goto`, adapter cranks) then moves the mark. Everything asserted through the app's views and flows.
 * Run: IT_LABEL=earnnav IT_PORT=19964 ~/leanmig/work/lean-app-it/addons-stack.sh npx vitest run __tests__/engine/addons/earn-nav.it.test.ts --testTimeout=900000 --hookTimeout=300000
 */
import { describe, it, expect, beforeAll } from "vitest";
import { execSync } from "node:child_process";
import { PublicKey } from "@solana/web3.js";
import { deploymentFromManifest } from "@percolator/lean";
import { LeanAdapter, memoryHints } from "@/lib/engine/lean";
import { addonDeploymentFromManifest } from "@/lib/engine/addons/deployment";
import type { AddonFlowDeps, AddonsContext } from "@/lib/engine/addons/context";
import { depositFlow, openFlow, closeFlow, sizeForNotional, type FlowDeps } from "@/lib/engine/flows";
import { enabled, loadStack, makeUser, note, sleep, usd, type Stack } from "./harness";
import { setupTranche } from "./setup/tranche";
import { readTranche, quoteExit, trancheRef, type TrancheView } from "@/lib/engine/addons/earn/tranche";
import { depositTrancheFlow, requestTrancheExitFlow, completeTrancheExitFlow, syncTrancheFlow } from "@/lib/engine/addons/earn/flows";
import { TERR, model } from "@/lib/engine/addons/vendor/tranche";

const near = (a: bigint, b: bigint) => (a > b ? a - b : b - a) <= b / 1000n + 2n;
const T = 900_000;

describe.skipIf(!enabled)("earn: the vault NAV really moves (local validator + Toly's price driver)", () => {
  let s: Stack, ctx: AddonsContext, ref: ReturnType<typeof trancheRef>, QUOTE: PublicKey;
  let alice: Awaited<ReturnType<typeof makeUser>>, bob: Awaited<ReturnType<typeof makeUser>>, carol: Awaited<ReturnType<typeof makeUser>>, trader: Awaited<ReturnType<typeof makeUser>>;
  const deps = (u: { wallet: AddonFlowDeps["wallet"] }): AddonFlowDeps => ({ ctx, wallet: u.wallet });
  const view = (owner?: PublicKey) => readTranche(ctx, ref, owner ?? null);
  const waitSlot = async (t: bigint) => { for (;;) { if (BigInt(await s.conn.getSlot("confirmed")) >= t) return; await sleep(1500); } };
  /** Toly's driver: move BTC to `factor` x its INITIAL price (relative to the deployment's initial marks), ETH unchanged */
  const gotoBtc = async (factorOfInit: number) => {
    const init: Record<string, number> = { BTC: Number(process.env.LEAN_IT_BTC_INIT ?? 50000), ETH: Number(process.env.LEAN_IT_ETH_INIT ?? 1500) };
    const mks = await ctx.lean.getMarkets();
    const eth = ((Number(mks.find((m) => m.symbol === "ETH")!.markPrice) / 1e6) / init.ETH * 100 - 100).toFixed(2);
    const btc = (factorOfInit * 100 - 100).toFixed(2);
    const cmd = process.env.LEAN_IT_BED_CMD!.replace("{BTC_PCT}", btc).replace("{ETH_PCT}", eth);
    for (let a = 1; ; a++) { try { execSync(cmd, { stdio: "inherit", env: process.env, timeout: 600_000 }); break; } catch (e) { if (a >= 4) throw e; await sleep(5000); } }
  };
  const sumsToNav = (v: TrancheView) => expect(v.seniorValue + v.juniorValue).toBe(v.nav);

  beforeAll(async () => {
    expect(process.env.LEAN_IT_BED_CMD, "price driver command (it-env.sh)").toBeTruthy();
    s = loadStack();
    const lean = deploymentFromManifest(s.leanManifest);
    QUOTE = lean.quoteMint;
    ctx = { conn: s.conn, lean: new LeanAdapter(s.conn, lean, memoryHints()), dep: addonDeploymentFromManifest(await setupTranche(s)) };
    ref = trancheRef(ctx);
    [alice, bob, carol, trader] = await Promise.all([makeUser(s, QUOTE, { usdc: 500 }), makeUser(s, QUOTE, { usdc: 500 }), makeUser(s, QUOTE, { usdc: 500 }), makeUser(s, QUOTE, { usdc: 500 })]);
  }, T);

  it("N0 deposits (junior $20, senior $60), then a trader opens a BTC long against the vault: the vault now holds a short BTC leg", async () => {
    await depositTrancheFlow(deps(bob), ref, "junior", usd(20));
    await depositTrancheFlow(deps(alice), ref, "senior", usd(60));
    const fd: FlowDeps = { adapter: ctx.lean, connection: s.conn, wallet: trader.wallet };
    await depositFlow(fd, usd(300));
    const btc = (await ctx.lean.getMarkets()).find((m) => m.symbol === "BTC")!;
    const r = await openFlow(fd, { marketId: "BTC", side: "long", size: sizeForNotional(usd(70), btc.markPrice) });
    note(`N0 trader filled ${r.filled}/${r.wanted}`);
    expect(r.filled * 100n).toBeGreaterThanOrEqual(r.wanted * 97n);
    const lp = await ctx.lean.client.getPortfolio(ctx.lean.deployment.vault!.portfolio);
    expect(lp!.legs.some((l) => l.rawBasis > 0n)).toBe(true);
    const v = await view(alice.kp.publicKey);
    sumsToNav(v); expect(v.impaired).toBe(false);
  }, T);

  let pre: TrancheView, loss: TrancheView;
  it("N1 LOSS: BTC +10% hurts the vault; after Sync the HIGHER-RISK class value drops by the whole NAV loss, the lower-risk value stays at its claim, values still sum to NAV", async () => {
    await syncTrancheFlow(deps(carol), ref);
    pre = await view(alice.kp.publicKey);
    const mk0 = (await ctx.lean.getMarkets()).find((m) => m.symbol === "BTC")!.markPrice;
    await gotoBtc((Number(mk0) / 1e6 / Number(process.env.LEAN_IT_BTC_INIT ?? 50000)) * 1.10);
    const p0 = carol.prompts.length;
    await syncTrancheFlow(deps(carol), ref);
    expect(carol.prompts.length - p0).toBe(1);
    loss = await view(alice.kp.publicKey);
    const dNav = pre.nav - loss.nav;
    note(`N1 NAV ${pre.nav} -> ${loss.nav} (loss ${dNav}); junior ${pre.juniorValue} -> ${loss.juniorValue}; senior ${pre.seniorValue} -> ${loss.seniorValue}; claim ${loss.claim}`);
    expect(dNav).toBeGreaterThan(0n);
    expect(dNav).toBeLessThan(pre.juniorValue);
    expect(loss.seniorValue).toBe(model.seniorVal(loss.nav, loss.claim));
    expect(loss.seniorValue).toBe(pre.seniorValue);                       // senior untouched while junior can absorb
    expect(pre.juniorValue - loss.juniorValue).toBe(dNav);                // junior took ALL of it
    expect(loss.claim).toBe(pre.claim);                                   // a loss never moves the claim
    expect(loss.impaired).toBe(false);
    sumsToNav(loss);
    expect(loss.user!.juniorValue).toBe(0n);                              // alice holds no junior: her value is the senior one
    expect(loss.user!.seniorValue).toBe(pre.user!.seniorValue);
    const b = await view(bob.kp.publicKey);
    expect(b.user!.juniorValue).toBeLessThan((await readTranche(ctx, ref, bob.kp.publicKey)).juniorValue); // bob owns part of the junior class only (seed holds the rest)
    expect(b.juniorPriceE6).toBeLessThan(pre.juniorPriceE6);
  }, T);

  it("N2 stale-leg deposit: a deposit AFTER the move, with the trader's portfolio leg NOT refreshed and no Sync first, is priced on the live vault state", async () => {
    const tAcct = (await ctx.lean.findAccount(trader.kp.publicKey))!, leg = tAcct.positions.find((p) => p.symbol === "BTC")!;
    expect(leg.unsettledPnl !== 0n).toBe(true); // the trader's leg has NOT been refreshed since the move: its K is stale (unsettled PnL still pending)
    note(`N2 trader BTC leg unsettled pnl ${leg.unsettledPnl} (stale), booked ${leg.bookedPnl}`);
    const before = await view(carol.kp.publicKey), amt = usd(5);
    const bal0 = await carol.balance();
    let outcome = "landed", code: number | null = null;
    try { await depositTrancheFlow(deps(carol), ref, "junior", amt); } catch (e) { outcome = "refused"; code = (e as { code?: number }).code ?? null; note(`N2 refusal ${String(e)}`); }
    note(`N2 deposit after price move with a stale trader leg: ${outcome} ${code ?? ""}`);
    if (outcome === "landed") {
      const after = await view(carol.kp.publicKey);
      expect(bal0 - (await carol.balance())).toBe(amt);
      expect(after.user!.juniorShares).toBeGreaterThan(0n);
      // priced at the post-loss junior value per share (not the stale pre-loss one): shares >= amount / price
      const price = before.juniorPriceE6;
      expect(after.user!.juniorShares * price >= (amt - amt / 500n) * 1_000_000n).toBe(true);
      sumsToNav(after);
    } else expect([122, 106, 126, TERR.impaired]).toContain(code);
  }, T);

  let gain: TrancheView;
  it("N3 GAIN: BTC well below its start lifts the vault above its high-water mark; after Sync the senior claim rose by model.claimBump(nav, hw, target) and the rest of the gain went to junior", async () => {
    await gotoBtc(0.90);
    const dbg = async (tag: string) => {
      const mk = (await ctx.lean.getMarkets()).find((m) => m.symbol === "BTC")!, lp = await ctx.lean.client.getPortfolio(ctx.lean.deployment.vault!.portfolio);
      note(`N3dbg ${tag}: BTC mark ${mk.markPrice} oracleAge ${mk.oracleAgeSlots}; LP cap ${lp!.capital} lockedMm ${lp!.totalLockedMm} legs ${JSON.stringify(lp!.legs.filter((l) => l.rawBasis > 0n).map((l) => ({ side: l.side, raw: String(l.rawBasis), pos: String(l.posPnl) })))}`);
    };
    await dbg("after goto");
    // the vault's profit is paid out of what the losing side realised into the market: the trader (a loser now) closes through the app, which refreshes + settles his leg
    await closeFlow({ adapter: ctx.lean, connection: s.conn, wallet: trader.wallet }, { marketId: "BTC" });
    await dbg("after trader close");
    const before = await view(alice.kp.publicKey);
    await syncTrancheFlow(deps(carol), ref);
    await dbg("after sync");
    gain = await view(alice.kp.publicKey);
    const bump = model.claimBump(gain.nav, before.cfg.hwNav, before.cfg.seniorTargetBps);
    note(`N3 NAV ${before.nav} -> ${gain.nav}; hw ${before.cfg.hwNav} -> ${gain.cfg.hwNav}; claim ${before.claim} -> ${gain.claim} (model bump ${bump})`);
    expect(gain.nav).toBeGreaterThan(before.cfg.hwNav);
    expect(bump).toBeGreaterThan(0n);
    expect(near(gain.claim - before.claim, bump)).toBe(true);
    expect(gain.seniorValue).toBe(gain.claim);
    expect(gain.juniorValue).toBe(gain.nav - gain.claim);
    expect(gain.juniorPriceE6).toBeGreaterThan(loss.juniorPriceE6);
    expect(gain.cfg.hwNav).toBeGreaterThanOrEqual(gain.nav - (gain.nav / 10_000n + 2n));
    sumsToNav(gain);
  }, T);

  const exitRow = async (u: typeof alice, cls: "senior" | "junior", part: bigint) => {
    const v = await view(u.kp.publicKey), all = cls === "senior" ? v.user!.seniorShares : v.user!.juniorShares, shares = all / part;
    const said = quoteExit(v, cls, shares);
    expect(said).toBeGreaterThan(0n);
    await requestTrancheExitFlow(deps(u), ref, cls, shares);
    const t = (await view(u.kp.publicKey)).user!.ticket!;
    expect(near(t.claim, said)).toBe(true);                               // what the screen said == what the ticket fixed
    await waitSlot(t.unlockSlot + 2n);
    const bal0 = await u.balance(), p0 = u.prompts.length;
    await completeTrancheExitFlow(deps(u), ref);
    expect(u.prompts.length - p0).toBe(1);
    const paid = (await u.balance()) - bal0;
    note(`N4 ${cls} exit said ${said} ticket ${t.claim} paid ${paid}`);
    expect(paid <= t.claim).toBe(true);
    expect(t.claim - paid <= t.claim / 500n + 2n).toBe(true);             // rounding / funding drift only
    expect((await view()).openTicket).toBeNull();
  };
  it("N4 exits after the move: a senior exit and a junior exit pay what the quote said (<= claim, within rounding)", async () => {
    await exitRow(alice, "senior", 2n);
    await exitRow(bob, "junior", 2n);
    sumsToNav(await view());
  }, T);
});
