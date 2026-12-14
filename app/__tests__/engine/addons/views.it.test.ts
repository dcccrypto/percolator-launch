// @vitest-environment node
/**
 * Market-limits journey on the local validator (Toly's d8dee78 stack + our FeedRelay and RiskController ELFs). Deployment fixtures are in
 * setup/views.ts (markets created through Core directly); every USER step goes through the app's adapter functions + flows + makeUser() wallets.
 * Run: cd app && IT_LABEL=views IT_PORT=19954 ~/leanmig/work/lean-app-it/addons-stack.sh npx vitest run __tests__/engine/addons/views.it.test.ts --testTimeout=600000 --hookTimeout=300000
 */
import { describe, it, expect, beforeAll } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { getAccount } from "@solana/spl-token";
import { deploymentFromManifest, deriveDexVault, parseDex, parseMarket, parsePortfolio, oracleFundingNetE6, SIDE } from "@percolator/lean";
import { LeanAdapter, memoryHints } from "@/lib/engine/lean";
import { addonDeploymentFromManifest } from "@/lib/engine/addons/deployment";
import type { AddonFlowDeps, AddonsContext } from "@/lib/engine/addons/context";
import { runPlan } from "@/lib/engine/addons/context";
import { depositFlow, type FlowDeps } from "@/lib/engine/flows";
import { parseRelayCfg } from "@/lib/engine/addons/vendor/feedrelay";
import { parseRiskCfg, parseTakerRec, deriveTakerRec } from "@/lib/engine/addons/vendor/risk";
import { fundingView, fundingLine, premiumE6, readPremiumRaw, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import { limitsView, previewOrder, maxOrderQty, limitsLines } from "@/lib/engine/addons/views/limits";
import { crankRelayFlow, discoverRiskCfg, planCrankRc, readFundingInput, readLimitsInput, rcTradeFlow } from "@/lib/engine/addons/views/rc";
import { readMarketItems } from "@/lib/engine/addons/views/read";
import { enabled, loadStack, makeUser, expectRefusal, note, sleep, usd, type Stack } from "./harness";
import { setupViews, writeSource, type ViewsSetup } from "./setup/views";

const RERR = { capacityFull: 1024, leverage: 1025, tooYoung: 1026 };
const TIMEOUT = 600_000, U = 1_000_000n;

// ---- verbatim port of the companions' independent reference (feedrelay-e2e.ts expectFund)
function expectFund(a: { oldP: bigint; prem: bigint; fundingCfg: bigint; mult: bigint; dt: bigint; maxMove: bigint; diff: bigint; empty: boolean; carry?: bigint; carrySign?: number }): [number, bigint, bigint, bigint, bigint, number] {
  const PREM_ZERO = 1n << 62n, FUND_D = 1_000_000n * 72_000n; // POS_SCALE * SLOTS_PER_8H: the funding carry denominator
  const stored = a.prem === 0n ? PREM_ZERO : a.prem, dead = (a.fundingCfg >> 16n) & 0xffffn, base = a.fundingCfg & 0xffffn, cap = ((a.fundingCfg >> 32n) & 0xffffn) * 100n, S = (a.fundingCfg >> 48n) & 0xffffn;
  const pos = stored >= PREM_ZERO; let abs = pos ? stored - PREM_ZERO : PREM_ZERO - stored;
  // Core decays the premium linearly over S slots at the END of each update; the relay charges the time-weighted average over the elapsed dt
  if (S !== 0n && a.dt !== 0n) abs = a.dt <= S ? (abs * (2n * S - a.dt)) / (2n * S) : (abs * S) / (2n * a.dt);
  const mag = ((abs > dead ? abs - dead : 0n) * a.mult) / 10_000n;
  let sign = 0, rate: bigint;
  if (pos) rate = mag + base; else if (base >= mag) rate = base - mag; else { rate = mag - base; sign = 1; }
  if (rate > cap) rate = cap;
  const eff = a.dt === 1n && a.maxMove > 1n ? a.maxMove >> 1n : a.maxMove, maxAllowed = (a.oldP * eff) / 10_000n;
  const rem = maxAllowed > a.diff ? maxAllowed - a.diff : 0n, dtCap = a.dt < 720_000n ? a.dt : 720_000n;
  const byCfg = dtCap === 0n || rem === 0n ? 0n : (a.oldP * (cap * dtCap)) / FUND_D;
  const fundCap = byCfg < rem ? byCfg : rem;
  const due = !(a.empty || a.fundingCfg === 0n || rate === 0n || dtCap === 0n);
  const tot = due ? ((a.carrySign ?? 0) === sign ? (a.carry ?? 0n) : 0n) + a.oldP * (rate * dtCap) : 0n;
  const whole = tot / FUND_D, frac = tot % FUND_D;
  const f = whole < fundCap ? whole : fundCap;
  return [f === 0n ? 0 : sign, f, rate, due ? (whole <= fundCap ? frac : FUND_D - 1n) : 0n, whole, sign];
}

describe.skipIf(!enabled)("market limits journey: FeedRelay funding + RiskController leverage (local validator)", () => {
  let s: Stack, ctx: AddonsContext, setup: ViewsSetup, DEX: PublicKey, QUOTE: PublicKey, DEXV: PublicKey;
  const flow = (u: { wallet: FlowDeps["wallet"] }): FlowDeps => ({ adapter: ctx.lean, connection: ctx.conn, wallet: u.wallet });
  const deps = (u: { wallet: AddonFlowDeps["wallet"] }): AddonFlowDeps => ({ ctx, wallet: u.wallet });
  const waitSlot = async (t: bigint) => { for (;;) { if (BigInt(await s.conn.getSlot("confirmed")) >= t) return; await sleep(500); } };
  const acct = async (k: PublicKey) => Buffer.from((await s.conn.getAccountInfo(k, "confirmed"))!.data);
  const conservation = async () => {
    const d = parseDex(await acct(DEX)), spl = (await getAccount(s.conn, DEXV, "confirmed")).amount;
    const sum = d.totalCapital + d.totalInsurance + d.totalResidual + d.totalRewards + d.totalBuffer;
    expect(spl).toBe(d.vaultBalance); expect(sum).toBe(d.vaultBalance);
  };
  const rawBasis = async (portfolio: PublicKey, market: PublicKey) => parsePortfolio(await acct(portfolio)).legs.find((l) => l.market.equals(market))?.rawBasis ?? 0n;
  const equityOf = async (u: { wallet: { publicKey: PublicKey } }) => { const a = (await ctx.lean.findAccount(u.wallet.publicKey))!; return a.capital + a.lockedMargin; };

  beforeAll(async () => {
    s = loadStack();
    const lean = deploymentFromManifest(s.leanManifest);
    DEX = lean.dex; QUOTE = lean.quoteMint; DEXV = deriveDexVault(lean.programs.percolator, DEX)[0];
    setup = await setupViews(s);
    const dep = addonDeploymentFromManifest(setup.manifest);
    ctx = { conn: s.conn, lean: new LeanAdapter(s.conn, lean, memoryHints()), dep };
    note(`views setup: relay market ${setup.relay.market.toBase58()} rc ${setup.rc.cfg.toBase58()} young ${setup.rcYoung.cfg.toBase58()} full ${setup.rcFull.cfg.toBase58()}`);
  }, TIMEOUT);

  it("A1 age gate: RC refuses opens before t0 + minAge with 1026 (view counts down), accepts after", async () => {
    const u = await makeUser(s, QUOTE, { usdc: 2000 });
    await depositFlow(flow(u), usd(1000));
    const { input } = await readLimitsInput(ctx, setup.rcYoung.cfg);
    const v = limitsView(input);
    expect(v.ageGateSlotsLeft).toBeGreaterThan(0n);
    expect(limitsLines(v, input.market.markPrice).join(" ")).toMatch(/New positions open in about/);
    const pre = previewOrder(input, { buys: true, qty: 1n * U, equity: await equityOf(u) });
    expect(pre.ok).toBe(false); if (!pre.ok) expect(pre.code).toBe(RERR.tooYoung);
    const p0 = u.prompts.length;
    await expectRefusal(rcTradeFlow(deps(u), { cfgAddress: setup.rcYoung.cfg, buys: true, qty: 1n * U }), RERR.tooYoung);
    expect(await rawBasis((await ctx.lean.findAccount(u.kp.publicKey))!.address, setup.rcYoung.market)).toBe(0n);
    await waitSlot(v.opensAtSlot + 2n);
    const v2 = limitsView((await readLimitsInput(ctx, setup.rcYoung.cfg)).input);
    expect(v2.ageGateSlotsLeft).toBe(0n);
    await rcTradeFlow(deps(u), { cfgAddress: setup.rcYoung.cfg, buys: true, qty: 1n * U });
    expect(await rawBasis((await ctx.lean.findAccount(u.kp.publicKey))!.address, setup.rcYoung.market)).toBe(1n * U);
    note(`A1 prompts for refused+landed trade: ${u.prompts.length - p0}`);
    await conservation();
  }, TIMEOUT);

  it("F1 funding: premium funding rate = the reference formula after a REAL crank (within 1 atom), sign: mark above index -> longs pay", async () => {
    const { market: mk, cfg, source } = setup.relay;
    const keeper = await makeUser(s, QUOTE, { usdc: 0 });
    const before = await readFundingInput(ctx, mk);
    expect(before.relay?.mode).toBe(1);
    const premRaw = before.market.premiumRaw;
    note(`F1 premiumEwma@352 raw=${premRaw} (neutral=${PREM_ZERO}) premium E6=${premiumE6(premRaw)} market fundingCfg=${before.market.fundingCfg}`);
    const view0 = fundingView(before.relay, before.market, before.nowSlot);
    expect(view0.kind).toBe("relay");
    await waitSlot(before.nowSlot + 40n);
    await writeSource(s, source, 100_000_000n);
    const preBuf = await acct(mk), pm = parseMarket(preBuf), cB = parseRelayCfg(await acct(cfg));
    const preInput = (await readFundingInput(ctx, mk)).market;
    note(`F1 carry in: ${cB.fundCarry} sign ${cB.carrySign} minFundDt ${cB.minFundDt}`);
    const F0 = oracleFundingNetE6(pm, 100_000_000n);
    const p0 = keeper.prompts.length;
    await crankRelayFlow(deps(keeper), cfg);
    expect(keeper.prompts.length - p0).toBe(1);
    const post = parseMarket(await acct(mk)), cA = parseRelayCfg(await acct(cfg)), F1 = oracleFundingNetE6(post, 100_000_000n);
    const dt = post.lastOracleSlot - pm.lastOracleSlot, sent = cA.cumFundE6 - cB.cumFundE6;
    const [refSign, refF, refRate, refCarry] = expectFund({ oldP: pm.markPrice, prem: readPremiumRaw(preBuf), fundingCfg: setup.relay.fundingCfg, mult: setup.relay.multBps, dt, maxMove: pm.maxMoveBps, diff: post.markPrice - pm.markPrice, empty: false, carry: cB.fundCarry, carrySign: cB.carrySign });
    // the VIEW, evaluated for the slot the crank landed in, on the pre-crank state
    const v = fundingView(cB, { ...preInput, premiumRaw: readPremiumRaw(preBuf) }, post.lastOracleSlot);
    if (v.kind !== "relay") throw new Error("expected a relay view");
    note(`F1 dt=${dt} sent=${sent} ref=${refF} view.next=${v.next.fundE6} rate=${v.rateE6} refRate=${refRate} net funding ${F0} -> ${F1}`);
    expect(post.markPrice).toBe(pm.markPrice);
    expect(sent >= refF - 1n && sent <= refF + 1n).toBe(true);
    expect(cA.fundCarry).toBe(refCarry); // the remainder carried in the cfg is the reference's too
    expect(v.next.fundE6 >= sent - 1n && v.next.fundE6 <= sent + 1n).toBe(true);
    expect(v.rateE6 < 0n ? -v.rateE6 : v.rateE6).toBe(refRate);
    if (premiumE6(readPremiumRaw(preBuf)) > 100n) { // mark above index beyond the deadband
      expect(v.payer).toBe("longs"); expect(refSign).toBe(0);
      expect(sent).toBeGreaterThan(0n);
      expect(F1! - F0!).toBe(-sent); // Core's K index: longs paid
    }
    expect(fundingLine(v, { side: "long", notional: 1_000n * U })).toMatch(/Longs pay shorts/);
    await conservation();
  }, TIMEOUT);

  it("F2 markets without a relay show flat / none honestly (no made-up rate)", async () => {
    const flat = await readFundingInput(ctx, setup.noRelay.market);
    const vf = fundingView(flat.relay, flat.market, flat.nowSlot);
    expect(vf.kind).toBe("flat"); expect("rateE6" in vf).toBe(false);
    expect(fundingLine(vf)).toMatch(/fixed small step/);
    const none = await readFundingInput(ctx, setup.noFunding.market);
    const vn = fundingView(none.relay, none.market, none.nowSlot);
    expect(vn.kind).toBe("none"); expect(none.market.fundingCfg).toBe(0n);
    expect(fundingLine(vn)).toMatch(/no funding/);
    // the list the panel reads shows all three kinds
    const items = await readMarketItems(ctx, null);
    expect(items.find((i) => i.address.equals(setup.relay.market))?.funding.kind).toBe("relay");
    const toly = items.filter((i) => ["BTC", "ETH"].includes(i.label)); // Toly's own adapter markets: no relay -> flat (cap set) or none, never relay
    expect(toly.length).toBe(2);
    for (const t of toly) expect(["flat", "none"]).toContain(t.funding.kind);
    note(`F2 Toly markets: ${toly.map((t) => `${t.label}=${t.funding.kind}`).join(", ")}`);
  }, TIMEOUT);

  it("L1 leverage: just under the displayed limit lands, just over is refused 1025; the limit rises after the permissionless crank", async () => {
    const rc = setup.rc, found = await discoverRiskCfg({ ...ctx, dep: { risk: { program: ctx.dep.risk!.program } } }, rc.market); // memcmp discovery path
    expect(found?.address.toBase58()).toBe(rc.cfg.toBase58());
    const bob = await makeUser(s, QUOTE, { usdc: 1500 });
    await depositFlow(flow(bob), usd(1000));
    const eq = await equityOf(bob);
    let { input } = await readLimitsInput(ctx, rc.cfg);
    let v = limitsView(input);
    expect(v.maxLevX100).toBe(200n); expect(v.targetX100).toBe(500n);
    const q = maxOrderQty(input, { buys: true, equity: eq });
    note(`L1 equity ${eq} displayed max ${v.maxLevX100} -> max qty ${q}`);
    expect(q).toBeGreaterThan(15n * U); expect(q).toBeLessThanOrEqual(20n * U);
    const over = (q * 103n) / 100n, under = (q * 97n) / 100n;
    const pOver = previewOrder(input, { buys: true, qty: over, equity: eq });
    expect(pOver.ok).toBe(false); if (!pOver.ok) expect(pOver.code).toBe(RERR.leverage);
    const bobPf = (await ctx.lean.findAccount(bob.kp.publicKey))!.address;
    await expectRefusal(rcTradeFlow(deps(bob), { cfgAddress: rc.cfg, buys: true, qty: over }), RERR.leverage);
    expect(await rawBasis(bobPf, rc.market)).toBe(0n);
    const p0 = bob.prompts.length;
    await rcTradeFlow(deps(bob), { cfgAddress: rc.cfg, buys: true, qty: under });
    expect(bob.prompts.length - p0).toBe(1);
    expect(await rawBasis(bobPf, rc.market)).toBe(under);
    // ratchet: +1x per epoch, permissionless; the view follows
    const keeper = await makeUser(s, QUOTE, { usdc: 0 });
    const c0 = parseRiskCfg(await acct(rc.cfg));
    await waitSlot(c0.ceilSlot + c0.epochSlots + 2n);
    await runPlan(deps(keeper), "Refreshing leverage limits…", async () => planCrankRc(ctx, { cfg: c0, cfgAddress: rc.cfg }));
    ({ input } = await readLimitsInput(ctx, rc.cfg)); v = limitsView(input);
    const c1 = parseRiskCfg(await acct(rc.cfg));
    // the ceiling rose (a fill after the epoch also touches the ratchet, so it may be more than one step above the launch value): the view equals min(stored, target) read from chain
    expect(c1.ceilX100).toBeGreaterThanOrEqual(300n);
    expect(v.storedCeilX100).toBe(c1.ceilX100);
    expect(v.maxLevX100).toBe(c1.ceilX100 < c1.lastTarget ? c1.ceilX100 : c1.lastTarget);
    note(`L1 after crank: stored ${c1.ceilX100} target ${c1.lastTarget} view ${v.maxLevX100}`);
    const carol = await makeUser(s, QUOTE, { usdc: 1500 });
    await depositFlow(flow(carol), usd(1000));
    const eqC = await equityOf(carol), q3 = maxOrderQty(input, { buys: true, equity: eqC });
    expect(q3).toBeGreaterThan(q);
    await expectRefusal(rcTradeFlow(deps(carol), { cfgAddress: rc.cfg, buys: true, qty: (q3 * 103n) / 100n }), RERR.leverage);
    const carolPf = (await ctx.lean.findAccount(carol.kp.publicKey))!.address;
    await rcTradeFlow(deps(carol), { cfgAddress: rc.cfg, buys: true, qty: (q3 * 97n) / 100n });
    expect(await rawBasis(carolPf, rc.market)).toBe((q3 * 97n) / 100n);
    await conservation();
  }, TIMEOUT);

  it("C1 capacity: with 60 of 100 units used by P2P open interest, room shows 40; 41 is refused 1024, 39 lands", async () => {
    const full = setup.rcFull;
    const dave = await makeUser(s, QUOTE, { usdc: 30_000 });
    await depositFlow(flow(dave), usd(20_000));
    const { input } = await readLimitsInput(ctx, full.cfg);
    const v = limitsView(input);
    expect(v.capacityUnits).toBe(100n * U); expect(v.usersLong).toBe(60n * U); expect(v.roomBuy).toBe(40n * U);
    expect(limitsLines(v, input.market.markPrice).join(" ")).toMatch(/Room left: \$4,000 to buy/);
    const eq = await equityOf(dave);
    const pre = previewOrder(input, { buys: true, qty: 41n * U, equity: eq });
    expect(pre.ok).toBe(false); if (!pre.ok) expect(pre.code).toBe(RERR.capacityFull);
    await expectRefusal(rcTradeFlow(deps(dave), { cfgAddress: full.cfg, buys: true, qty: 41n * U }), RERR.capacityFull);
    const ok = previewOrder(input, { buys: true, qty: 39n * U, equity: eq });
    expect(ok.ok).toBe(true);
    await rcTradeFlow(deps(dave), { cfgAddress: full.cfg, buys: true, qty: 39n * U });
    const davePf = (await ctx.lean.findAccount(dave.kp.publicKey))!.address;
    expect(await rawBasis(davePf, full.market)).toBe(39n * U);
    const after = limitsView((await readLimitsInput(ctx, full.cfg)).input);
    expect(after.roomBuy >= 1n * U && after.roomBuy < 3n * U).toBe(true); // 1 unit + what the fill's spread / fees added to the LP's capital (N = lambda*C/P grows)
    expect(parsePortfolio(await acct(davePf)).legs.find((l) => l.market.equals(full.market))?.side).toBe(SIDE.LONG);
    // ---- v2: the RC gate does not limit reducing: while opens are refused (market full) a position-reducing order is accepted
    const davePfk = davePf;
    const rec = parseTakerRec(await acct(deriveTakerRec(ctx.dep.risk!.program, full.cfg, davePfk)[0]));
    expect(rec.isLong).toBe(true); expect(rec.mag).toBe(39n * U); // the first RC fill created the coverage record
    let st = (await readLimitsInput(ctx, full.cfg, davePfk)).input, vv = limitsView(st);
    expect(vv.alwaysExitUnits).toBe(39n * U); expect(vv.handoffUnits).toBe(0n);
    expect(limitsLines(vv, st.market.markPrice).join(" ")).toMatch(/reducing is not subject to them/);
    const openMore = previewOrder(st, { buys: true, qty: 5n * U, equity: eq });
    expect(openMore.ok).toBe(false); if (!openMore.ok) expect(openMore.code).toBe(RERR.capacityFull);
    await expectRefusal(rcTradeFlow(deps(dave), { cfgAddress: full.cfg, buys: true, qty: 5n * U }), RERR.capacityFull); // opening: refused
    expect(previewOrder(st, { buys: false, qty: 20n * U, equity: eq })).toMatchObject({ ok: true, kind: "exit" });
    const pr = dave.prompts.length;
    await rcTradeFlow(deps(dave), { cfgAddress: full.cfg, buys: false, qty: 20n * U }); // reducing: accepted, same market, same moment
    expect(dave.prompts.length - pr).toBe(1);
    expect(await rawBasis(davePf, full.market)).toBe(19n * U);
    expect(parseTakerRec(await acct(deriveTakerRec(ctx.dep.risk!.program, full.cfg, davePf)[0])).mag).toBe(19n * U);
    const cf = parseRiskCfg(await acct(full.cfg));
    expect(cf.rcLong).toBe(19n * U); expect(cf.rcShort).toBe(0n); // cfg aggregates == sum of records
    st = (await readLimitsInput(ctx, full.cfg, davePf)).input; vv = limitsView(st);
    expect(vv.alwaysExitUnits).toBe(19n * U);
    // a full close of a covered position lands too (known limits: limits.ts)
    await rcTradeFlow(deps(dave), { cfgAddress: full.cfg, buys: false, qty: 19n * U });
    expect(await rawBasis(davePf, full.market)).toBe(0n);
    await conservation();
  }, TIMEOUT);

  it("H1 v2 hand-off: a P2P-opened short (no coverage record) closed into the LP is refused 1031 and the view says why", async () => {
    const full = setup.rcFull, b = full.pair.b;
    const wallet = { publicKey: b.publicKey, signTransaction: async (tx: import("@solana/web3.js").Transaction) => { tx.partialSign(b); return tx; } };
    const bPf = (await ctx.lean.findAccount(b.publicKey))!.address;
    const st = (await readLimitsInput(ctx, full.cfg, bPf)).input, v = limitsView(st);
    expect(v.handoffUnits).toBe(60n * U); expect(v.alwaysExitUnits).toBe(0n);
    expect(limitsLines(v, st.market.markPrice).join(" ")).toMatch(/opened elsewhere/);
    const pre = previewOrder(st, { buys: true, qty: 10n * U, equity: 1n * U });
    expect(pre.ok).toBe(false); if (!pre.ok) expect(pre.code).toBe(1031);
    await expectRefusal(rcTradeFlow(deps({ wallet }), { cfgAddress: full.cfg, buys: true, qty: 10n * U }), 1031);
    expect(await rawBasis(bPf, full.market)).toBe(60n * U); // untouched
  }, TIMEOUT);

  it("D1 deployment manifest part matches the programs", () => {
    expect(ctx.dep.feedRelay?.toBase58()).toBe(s.programs.feed_relay.programId.toBase58());
    expect(ctx.dep.risk?.program.toBase58()).toBe(s.programs.risk_controller.programId.toBase58());
  });
});
