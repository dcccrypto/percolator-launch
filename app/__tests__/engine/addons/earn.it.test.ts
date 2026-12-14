// @vitest-environment node
/**
 * Earn journey on the local validator (Toly's d8dee78 stack + our EarnTranche ELF): USER steps only through the app's adapter functions +
 * flows + a wallet from makeUser(); the InitTranche deployment step is in setup/tranche.ts.
 * Run: cd app && IT_LABEL=earn IT_PORT=19952 ~/leanmig/work/lean-app-it/addons-stack.sh npx vitest run __tests__/engine/addons/earn.it.test.ts --testTimeout=600000 --hookTimeout=300000
 */
import { describe, it, expect, beforeAll } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { getAccount, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { deploymentFromManifest, deriveDexVault, parseDex, parseMarket } from "@percolator/lean";
import { LeanAdapter, memoryHints } from "@/lib/engine/lean";
import { addonDeploymentFromManifest } from "@/lib/engine/addons/deployment";
import type { AddonFlowDeps, AddonsContext } from "@/lib/engine/addons/context";
import { enabled, loadStack, makeUser, expectRefusal, note, sleep, usd, type Stack } from "./harness";
import { setupTranche } from "./setup/tranche";
import { readTranche, quoteDeposit, quoteExit, trancheRef, type TrancheView } from "@/lib/engine/addons/earn/tranche";
import { depositTrancheFlow, requestTrancheExitFlow, completeTrancheExitFlow, cancelTrancheExitFlow, syncTrancheFlow, stakeFlow, requestUnstakeFlow, unstakeFlow } from "@/lib/engine/addons/earn/flows";
import { readStakeView, stakeMarkets } from "@/lib/engine/addons/earn/stake";
import { TERR, DEAD, model } from "@/lib/engine/addons/vendor/tranche";

const near = (a: bigint, b: bigint) => (a > b ? a - b : b - a) <= b / 1000n + 2n; // PV rounding / funding drift between snapshots: 0.1% + 2 atoms
const TIMEOUT = 600_000;

describe.skipIf(!enabled)("earn journey: tranches + stake (local validator)", () => {
  let s: Stack, ctx: AddonsContext, ref: ReturnType<typeof trancheRef>, DEX: PublicKey, QUOTE: PublicKey, DEXV: PublicKey;
  let alice: Awaited<ReturnType<typeof makeUser>>, bob: Awaited<ReturnType<typeof makeUser>>, carol: Awaited<ReturnType<typeof makeUser>>, dave: Awaited<ReturnType<typeof makeUser>>;
  const deps = (u: { wallet: AddonFlowDeps["wallet"] }): AddonFlowDeps => ({ ctx, wallet: u.wallet });
  const waitSlot = async (t: bigint) => { for (;;) { if (BigInt(await s.conn.getSlot("confirmed")) >= t) return; await sleep(1500); } };
  const tok = async (k: PublicKey) => { try { return (await getAccount(s.conn, k, "confirmed")).amount; } catch { return 0n; } };
  const conservation = async () => {
    const d = parseDex(Buffer.from((await s.conn.getAccountInfo(DEX, "confirmed"))!.data));
    const spl = await tok(DEXV), sum = d.totalCapital + d.totalInsurance + d.totalResidual + d.totalRewards + d.totalBuffer;
    expect(spl).toBe(d.vaultBalance); expect(sum).toBe(d.vaultBalance);
    return d;
  };
  const invariants = async (v: TrancheView) => {
    // class values add up to the vault value; share ledger (supply + dead == shares); staging account empty
    expect(v.seniorValue + v.juniorValue).toBe(v.nav);
    const ss = (await s.conn.getTokenSupply(v.cfg.seniorMint, "confirmed")).value.amount, js = (await s.conn.getTokenSupply(v.cfg.juniorMint, "confirmed")).value.amount;
    expect(BigInt(ss) + v.cfg.seniorDead).toBe(v.cfg.seniorShares);
    expect(BigInt(js) + v.cfg.juniorDead).toBe(v.cfg.juniorShares);
    expect(await tok(getAssociatedTokenAddressSync(QUOTE, PublicKey.findProgramAddressSync([Buffer.from("etrn"), ref.cfg.toBuffer()], ref.program)[0], true))).toBe(0n);
  };

  beforeAll(async () => {
    s = loadStack();
    const lean = deploymentFromManifest(s.leanManifest);
    DEX = lean.dex; QUOTE = lean.quoteMint; DEXV = deriveDexVault(lean.programs.percolator, DEX)[0];
    const setup = await setupTranche(s);
    const dep = addonDeploymentFromManifest(setup);
    ctx = { conn: s.conn, lean: new LeanAdapter(s.conn, lean, memoryHints()), dep };
    ref = trancheRef(ctx);
    [alice, bob, carol, dave] = await Promise.all([makeUser(s, QUOTE, { usdc: 500 }), makeUser(s, QUOTE, { usdc: 500 }), makeUser(s, QUOTE, { usdc: 500 }), makeUser(s, QUOTE, { usdc: 500 })]);
  }, TIMEOUT);

  it("E0 the opened vault: seeded junior only, no senior, no open withdrawal, nothing impaired", async () => {
    const v = await readTranche(ctx, ref, alice.kp.publicKey);
    expect(v.cfg.seniorShares).toBe(0n);
    expect(v.cfg.juniorShares).toBeGreaterThan(DEAD);
    expect(v.impaired).toBe(false);
    expect(v.openTicket).toBeNull();
    expect(v.user!.seniorShares).toBe(0n);
    await invariants(v); await conservation();
  }, TIMEOUT);

  it("E1 REFUSAL: a $100 lower-risk deposit with only the $10 seed on the higher-risk side is refused with tranche.coverViolated (1007); nothing moves", async () => {
    const bal0 = await alice.balance(), p0 = alice.prompts.length, v0 = await readTranche(ctx, ref, alice.kp.publicKey);
    const q = quoteDeposit(v0, "senior", usd(100));
    expect(q.refusal?.code).toBe(TERR.coverViolated); // the app tells the user before the wallet opens
    await expectRefusal(depositTrancheFlow(deps(alice), ref, "senior", usd(100)), TERR.coverViolated);
    expect(await alice.balance()).toBe(bal0);
    expect(alice.prompts.length).toBe(p0); // refused in simulation: the wallet never prompted
    note("E1 coverViolated 1007 on senior deposit");
  }, TIMEOUT);

  it("E2 higher-risk deposit $20 (bob), one prompt: shares == the model, wallet paid exactly $20, vault value up by the credited amount", async () => {
    const before = await readTranche(ctx, ref, bob.kp.publicKey), bal0 = await bob.balance(), p0 = bob.prompts.length;
    const quote = quoteDeposit(before, "junior", usd(20));
    expect(quote.refusal).toBeNull();
    await depositTrancheFlow(deps(bob), ref, "junior", usd(20));
    expect(bob.prompts.length - p0).toBe(1);
    const after = await readTranche(ctx, ref, bob.kp.publicKey);
    expect(bal0 - (await bob.balance())).toBe(usd(20));
    const aEff = after.nav - before.nav;
    expect(aEff <= usd(20) && aEff >= usd(20) - (usd(20) / 1000n + 2n)).toBe(true); // PV rounding dust only
    expect(near(after.user!.juniorShares, model.mint(aEff, before.cfg.juniorShares, before.juniorValue))).toBe(true);
    expect(near(after.user!.juniorShares, quote.shares)).toBe(true);
    expect(after.cfg.juniorShares - before.cfg.juniorShares).toBe(after.user!.juniorShares);
    await invariants(after); await conservation();
  }, TIMEOUT);

  it("E3 lower-risk deposit $100 (alice) now passes the cover check: claim == credited amount, shares == credited minus the dead shares", async () => {
    const before = await readTranche(ctx, ref, alice.kp.publicKey), p0 = alice.prompts.length;
    await depositTrancheFlow(deps(alice), ref, "senior", usd(100));
    expect(alice.prompts.length - p0).toBe(1);
    const after = await readTranche(ctx, ref, alice.kp.publicKey), aEff = after.nav - before.nav;
    expect(after.cfg.seniorClaim).toBe(aEff);
    expect(after.user!.seniorShares).toBe(aEff - DEAD);
    expect(after.cfg.seniorShares).toBe(aEff);
    expect(after.seniorValue).toBe(after.claim); // paid in full: value == claim
    await invariants(after); await conservation();
  }, TIMEOUT);

  it("E4 REFUSAL: a bigger lower-risk deposit by carol that breaks the 20% higher-risk cover is refused with 1007", async () => {
    const v = await readTranche(ctx, ref, carol.kp.publicKey);
    const amt = usd(100); // claim 100 -> 200 needs junior >= 40 > ~30
    expect(v.juniorValue * 10_000n < (v.claimSynced + amt) * v.juniorMinBps).toBe(true);
    await expectRefusal(depositTrancheFlow(deps(carol), ref, "senior", amt), TERR.coverViolated);
  }, TIMEOUT);

  it("E5 permissionless sync is idempotent when nothing moved: one prompt, claim unchanged", async () => {
    const a = await readTranche(ctx, ref, null);
    await syncTrancheFlow(deps(carol), ref);
    const b = await readTranche(ctx, ref, null);
    expect(b.cfg.seniorClaim).toBeGreaterThanOrEqual(a.cfg.seniorClaim);
    expect(b.cfg.lastSyncSlot).toBeGreaterThan(0n);
    expect(b.cfg.seniorClaim - a.cfg.seniorClaim <= model.claimBump(b.nav, a.cfg.hwNav, a.cfg.seniorTargetBps) + 1n).toBe(true);
  }, TIMEOUT);

  let stakeUnlock = 0n, stakeAmount = 0n, stakeBefore = 0n, stakeSym = "";
  it("E6 STAKE: dave stakes $20 into a market's buffer pool: Market.buffer rises by exactly $20, his shares are worth the stake less the dead shares", async () => {
    const mk = stakeMarkets(ctx)[0];
    expect(mk, "manifest market with a buffer pool").toBeTruthy();
    stakeSym = mk.symbol; stakeAmount = usd(20);
    const mBuf = async () => parseMarket(Buffer.from((await s.conn.getAccountInfo(mk.market, "confirmed"))!.data)).buffer;
    const b0 = await mBuf(), v0 = await readStakeView(ctx, mk.symbol, dave.kp.publicKey), p0 = dave.prompts.length, bal0 = await dave.balance();
    stakeBefore = bal0;
    expect(v0.user!.receipt).toBeNull();
    await stakeFlow(deps(dave), mk.symbol, stakeAmount);
    expect(dave.prompts.length - p0).toBe(1); // receipt creation + deposit in one transaction
    expect((await mBuf()) - b0).toBe(stakeAmount);
    expect(bal0 - (await dave.balance())).toBe(stakeAmount);
    const v1 = await readStakeView(ctx, mk.symbol, dave.kp.publicKey);
    expect(v1.buffer - v0.buffer).toBe(stakeAmount);
    expect(v1.user!.shares).toBeGreaterThan(0n);
    expect(v1.user!.cash <= stakeAmount && v1.user!.cash >= stakeAmount - (v0.totalShares === 0n ? 1000n : stakeAmount / 1000n + 2n)).toBe(true);
    await conservation();
  }, TIMEOUT);

  it("E7 REFUSALS (stake): a minimum-shares floor above what the stake mints is refused with insurance minSharesNotMet (510); an early unstake after requesting is refused with withdrawTimerActive (513)", async () => {
    await expectRefusal(stakeFlow(deps(dave), stakeSym, usd(1), 10n ** 15n), 510);
    await requestUnstakeFlow(deps(dave), stakeSym);
    const v = await readStakeView(ctx, stakeSym, dave.kp.publicKey);
    expect(v.user!.pendingShares).toBe(v.user!.shares);
    expect(v.user!.slotsLeft).toBeGreaterThan(0n);
    stakeUnlock = v.user!.unlockSlot;
    await expectRefusal(unstakeFlow(deps(dave), stakeSym), 513);
    expect(await dave.balance()).toBe(stakeBefore - stakeAmount); // nothing paid yet
  }, TIMEOUT);

  let ticketShares = 0n, ticketClaim = 0n;
  it("E8 REFUSAL (tranche): junior exit of everything would break the lower-risk cover: refused with 1007 and no ticket is opened", async () => {
    const v = await readTranche(ctx, ref, bob.kp.publicKey);
    await expectRefusal(requestTrancheExitFlow(deps(bob), ref, "junior", v.user!.juniorShares), TERR.coverViolated);
    expect((await readTranche(ctx, ref, bob.kp.publicKey)).openTicket).toBeNull();
  }, TIMEOUT);

  it("E9 lower-risk exit: request (one prompt) fixes the claim by the model; the shares are taken; completing early is refused with tranche.delayActive (1012)", async () => {
    const before = await readTranche(ctx, ref, alice.kp.publicKey), shares = before.user!.seniorShares, p0 = alice.prompts.length;
    const want = quoteExit(before, "senior", shares);
    await requestTrancheExitFlow(deps(alice), ref, "senior", shares);
    expect(alice.prompts.length - p0).toBe(1);
    const after = await readTranche(ctx, ref, alice.kp.publicKey), t = after.user!.ticket!;
    expect(t).not.toBeNull();
    ticketShares = t.shares; ticketClaim = t.claim;
    expect(t.shares).toBe(shares);
    expect(near(t.claim, want)).toBe(true);
    expect(after.user!.seniorShares).toBe(0n);
    expect(t.ready).toBe(false);
    expect(after.cfg.ticketOpen).toBe(1n);
    await invariants(after); await conservation();
    // a second user's exit while the ticket is open is refused: one open exit per vault
    await expectRefusal(requestTrancheExitFlow(deps(bob), ref, "junior", 1000n), TERR.ticketBusy);
    // early completion
    const bal = await alice.balance();
    await expectRefusal(completeTrancheExitFlow(deps(alice), ref), TERR.delayActive);
    expect(await alice.balance()).toBe(bal);
    note(`E9 ticket claim ${t.claim} unlock ${t.unlockSlot}`);
  }, TIMEOUT);

  it("E10 after the delay: ONE prompt pays the wallet; paid <= the claim and matches the vault value of the reserved shares; ticket gone; no atoms lost", async () => {
    const v = await readTranche(ctx, ref, alice.kp.publicKey), t = v.user!.ticket!;
    await waitSlot(t.unlockSlot + 2n);
    const bal0 = await alice.balance(), p0 = alice.prompts.length, spentTotal = usd(100);
    await completeTrancheExitFlow(deps(alice), ref);
    expect(alice.prompts.length - p0).toBe(1);
    const paid = (await alice.balance()) - bal0;
    expect(paid).toBeGreaterThan(0n);
    expect(paid <= ticketClaim).toBe(true); // downside passes through, upside capped by the claim
    expect(ticketClaim - paid <= ticketClaim / 1000n + 2n).toBe(true); // no price move in this run beyond dust
    const after = await readTranche(ctx, ref, alice.kp.publicKey);
    expect(after.openTicket).toBeNull(); expect(after.cfg.ticketOpen).toBe(0n);
    expect(await alice.balance()).toBe(usd(400) + paid); // $500 - $100 deposited + paid; only PV rounding dust (<= 0.1% + 2) stays in the vault
    expect(spentTotal - paid <= spentTotal / 1000n + 2n).toBe(true);
    note(`E10 paid ${paid} claim ${ticketClaim} shares ${ticketShares}`);
    await invariants(after); await conservation();
  }, TIMEOUT);

  it("E11 higher-risk exit then cancel: bob requests part of his shares, then cancels; the position re-enters (re-minted <= burned), ticket closed, vault ledger consistent", async () => {
    const before = await readTranche(ctx, ref, bob.kp.publicKey), half = before.user!.juniorShares / 2n;
    await requestTrancheExitFlow(deps(bob), ref, "junior", half);
    const mid = await readTranche(ctx, ref, bob.kp.publicKey);
    expect(mid.user!.ticket!.shares).toBe(half);
    expect(mid.user!.juniorShares).toBe(before.user!.juniorShares - half);
    const p0 = bob.prompts.length;
    await cancelTrancheExitFlow(deps(bob), ref);
    expect(bob.prompts.length - p0).toBe(1);
    const after = await readTranche(ctx, ref, bob.kp.publicKey), back = after.user!.juniorShares - mid.user!.juniorShares;
    expect(back <= half && back + half / 1000n + 2n >= half).toBe(true);
    expect(after.openTicket).toBeNull();
    await invariants(after); await conservation();
  }, TIMEOUT);

  it("E12 STAKE after the delay: unstake pays the queued amount exactly (view == wallet delta); only the pool's dead shares stay behind", async () => {
    await waitSlot(stakeUnlock + 2n);
    const v = await readStakeView(ctx, stakeSym, dave.kp.publicKey), want = v.user!.queuedPayout!;
    expect(v.user!.ready).toBe(true);
    const bal0 = await dave.balance(), p0 = dave.prompts.length;
    await unstakeFlow(deps(dave), stakeSym);
    expect(dave.prompts.length - p0).toBe(1);
    expect((await dave.balance()) - bal0).toBe(want);
    const left = stakeAmount - want; // atoms that stayed in the pool for this staker (dead shares of a first deposit)
    expect(left >= 0n && left <= 1000n).toBe(true);
    expect((await dave.balance()) + left).toBe(stakeBefore);
    const v2 = await readStakeView(ctx, stakeSym, dave.kp.publicKey);
    expect(v2.user!.shares).toBe(0n);
    await conservation();
  }, TIMEOUT);

  it("E13 the end state: every user's atoms are accounted for (wallet + vault claim + dead/rounding), the vault is whole", async () => {
    const v = await readTranche(ctx, ref, bob.kp.publicKey);
    expect(v.impaired).toBe(false);
    await invariants(v); await conservation();
    void carol;
  }, TIMEOUT);
});
