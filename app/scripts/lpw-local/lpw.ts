// generated from ~/leanmig/e2e/journey/journey.ts lines 22-257 (steps 0-3) + the lpWithdraw scenario (appended below)
import fs from "node:fs";
import path from "node:path";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import { createAccount as createTokAccount, mintTo, getAccount, TOKEN_PROGRAM_ID, createAssociatedTokenAccount, getAssociatedTokenAddressSync } from "@solana/spl-token";
import {
  LeanClient, CompanionClient, deploymentFromManifest, companionDeploymentFromJson, describeCompanionError, describeError,
  parseMarket, parsePortfolio, parseDex, oracleFundingNetE6, oracleFundingCapE6, deriveInsPool, insInitPool, refreshLeg, K_ZERO, K_SCALE, companions,
} from "@percolator/lean";
import { Journey, HERE, MANIFEST_PATH, readKeypair, setPyth, sleep, log64, sha256, bigStr } from "/Users/khubair/leanmig/e2e/journey/lib.ts";
import { LeanAdapter } from "@/lib/engine/lean";
import { addonDeploymentFromStack, leanManifestFromStack } from "@/lib/engine/addons/deployment";
import { checkWithdraw, findMaxWithdraw, lpWithdrawFlow, readLiquidity, readParsedBooks, proposeMax, planLpWithdraw, tokenAmountOf } from "@/lib/engine/addons/views/lp-withdraw";
import { EngineRefusal } from "@/lib/engine/send";
const { launcher, feedRelay, riskController, riskExit } = companions;

const FUND_WINDOW = BigInt(process.env.FUND_WINDOW_SLOTS ?? "80");
const MOVE_WINDOW = BigInt(process.env.MOVE_WINDOW_SLOTS ?? "50");
const STOP_AFTER = Number(process.env.STOP_AFTER ?? "99");
const U = 1_000_000n;
const fx = (q: bigint) => `${q < 0n ? "-" : ""}${(q < 0n ? -q : q) / U}.${((q < 0n ? -q : q) % U).toString().padStart(6, "0")}`;
const cdiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const abs = (a: bigint) => (a < 0n ? -a : a);
const PREM_ZERO = 1n << 62n;
const FUND_DEN = feedRelay.FUND_CARRY_DEN; // POS_SCALE * SLOTS_PER_8H (Core units)
const packFund = (dead: bigint, base: bigint, cap: bigint, decay = 0n) => base | (dead << 16n) | (cap << 32n) | (decay << 48n);
/** Core Market.premiumEwma @352 (Layout.lean:168), biased by PREM_ZERO */
const premOf = (b: Buffer) => b.readBigUInt64LE(352);

async function main() {
  const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  if (manifest.schema !== "percolator-lean-stack/1") throw new Error(`manifest schema ${manifest.schema}`);
  if (manifest.coreRev !== "a653dcf") throw new Error(`Core rev ${manifest.coreRev} is not a653dcf`);
  const conn = new Connection(manifest.rpc, "confirmed");
  const funder = readKeypair(manifest.keyFiles.funder), protocolOwner = readKeypair(manifest.keyFiles.protocolOwner);
  const pid = (n: string) => new PublicKey(manifest.programs[n].id);
  const P = pid("percolator"), IM = pid("insurance_module"), LP_ID = pid("launcher"), RP_ID = pid("feed_relay"), RC_ID = pid("risk_controller");
  const DEX = new PublicKey(manifest.singletons.dex), MINT = new PublicKey(manifest.mint), LCFG = new PublicKey(manifest.singletons.launcherCfg);
  const cdep = companionDeploymentFromJson({ launcher: LP_ID.toBase58(), feedRelay: RP_ID.toBase58(), riskController: RC_ID.toBase58(), launcherCfgs: [LCFG.toBase58()] });
  const runId = process.env.RUN_ID ?? new Date().toISOString().replace(/[:.]/g, "-");
  const j = new Journey(conn, funder, manifest, runId, cdep);
  const lean = new LeanClient(conn, deploymentFromManifest({ abi: "v2", ...manifest.legacy }));
  const cc = new CompanionClient(conn, cdep);
  const VAULT = new PublicKey(manifest.singletons.dexVault);
  const V = { dex: DEX, mint: MINT, vault: VAULT };
  const SOL = manifest.pythFeeds.SOL as { pda: string; feedId: string; bump: number; shard: number };
  const SRC = new PublicKey(SOL.pda), FEED_ID = Buffer.from(SOL.feedId, "hex");
  j.log(`journey run ${runId}: rpc ${manifest.rpc} core ${P.toBase58().slice(0, 8)} launcher ${LP_ID.toBase58().slice(0, 8)} relay ${RP_ID.toBase58().slice(0, 8)} rc ${RC_ID.toBase58().slice(0, 8)}`);

  // ------------------------------------------------------------ token ledger (conservation term: vault + every tracked token account == minted)
  const tracked = new Map<string, PublicKey>(); let minted = 0n;
  const tokFor = async (name: string, owner: PublicKey, amt = 0n) => {
    const t = await createTokAccount(conn, funder, MINT, owner, Keypair.generate(), { commitment: "confirmed" });
    tracked.set(name, t); if (amt > 0n) { await mintTo(conn, funder, MINT, t, funder, amt, [], { commitment: "confirmed" }); minted += amt; } return t;
  };
  const tokBal = async (t: PublicKey) => (await getAccount(conn, t, "confirmed")).amount;
  const vault0 = await tokBal(VAULT); // tokens already in the Dex vault before this run (0 on a fresh stack; ASSUMED constant while the run is going)
  const keys: Record<string, PublicKey> = { dex: DEX, vaultTok: VAULT };
  /** step 7 after every step: V == SPL vault; C+I+R+F+B == V; Σ tracked token accounts + vault == minted; SDK checkInvariants (Σ portfolios == C, Σ markets == I/R/F/B, OI, ADL). */
  const conservation = async (id: string) => {
    const dex = parseDex(await j.acct(DEX)), spl = await tokBal(VAULT);
    const sum = dex.totalCapital + dex.totalInsurance + dex.totalResidual + dex.totalRewards + dex.totalBuffer;
    let held = 0n; const parts: string[] = [];
    for (const [n, t] of tracked) { const b = await tokBal(t); held += b; parts.push(`${n}=${b}`); }
    j.check(`${id}.V=SPL`, spl === dex.vaultBalance, `V (Dex.vaultBalance) ${dex.vaultBalance} == SPL vault ${spl}`);
    j.check(`${id}.C+I+R+F+B=V`, sum === dex.vaultBalance, `C ${dex.totalCapital} + I ${dex.totalInsurance} + R ${dex.totalResidual} + F ${dex.totalRewards} + B ${dex.totalBuffer} = ${sum} == V ${dex.vaultBalance}`);
    j.check(`${id}.tokens`, spl + held === minted + vault0, `vault ${spl} + tracked token accounts ${held} (${parts.join(" ")}) == minted ${minted} + vault before the run ${vault0}`, vault0 === 0n ? "independent" : "ASSUMED");
    const rep = await lean.checkInvariants();
    j.check(`${id}.sdk-invariants`, rep.ok, rep.ok ? "SDK checkInvariants: V/C/I/R/F/B sums over all markets + portfolios, OI, ADL, margins" : rep.problems.join("; "));
  };
  const stepDone = async (n: number, name: string) => { await conservation(`S${n}.conservation`); await j.snapshot(`after-${n}-${name}`, { ...keys }); if (n >= STOP_AFTER) { finish(); process.exit(0); } };
  const finish = () => {
    const failed = j.rows.filter((r) => !r.ok).length;
    fs.writeFileSync(path.join(j.outDir, "result.json"), JSON.stringify({ runId, rpc: manifest.rpc, rows: j.rows, passed: j.rows.length - failed, failed, txs: j.txs.length }, bigStr, 1));
    j.log(`JOURNEY ${runId}: ${j.rows.length - failed} ok / ${failed} FAILED, ${j.txs.length} txs, out ${j.outDir}`);
    return failed;
  };
  const run = async (n: number, name: string, f: () => Promise<void>) => {
    j.step = `${n}.${name}`; j.log(`=== step ${n}: ${name}`);
    await j.snapshot(`before-${n}-${name}`, { ...keys });
    try { await f(); } catch (e: any) { j.check(`S${n}.fatal`, false, `${String(e?.message ?? e).slice(0, 900)}`); throw e; }
    await stepDone(n, name);
  };

  // ------------------------------------------------------------ preflight (not a numbered step): the deployed code is the pinned code
  j.step = "0.preflight";
  for (const n of ["percolator", "launcher", "feed_relay", "risk_controller"]) {
    const prog = await j.acct(pid(n)), pd = new PublicKey(prog.subarray(4, 36)), pdd = await j.acct(pd), want = manifest.programs[n];
    const elf = pdd.subarray(45, 45 + want.len);
    j.check(`P0.elf.${n}`, sha256(elf) === want.sha256 && pdd.subarray(45 + want.len).every((x) => x === 0), `on-chain ProgramData sha256 ${sha256(elf).slice(0, 16)} == manifest pin ${want.sha256.slice(0, 16)} (${want.len} B, zero tail)`);
  }
  const pins = JSON.parse(fs.readFileSync(path.join(path.dirname(MANIFEST_PATH), "pins.json"), "utf8"));
  j.check("P0.core-rev", manifest.coreRev === "a653dcf" && (pins.rev === "a653dcf"), `manifest coreRev ${manifest.coreRev}, pins.json rev ${pins.rev} (Core a653dcf; no d8dee78 pin used)`);

  // ------------------------------------------------------------ participants' keys and tokens
  const creator = Keypair.generate(), lpFunder = Keypair.generate(), lpAuth = Keypair.generate(), riskAuth = Keypair.generate(), riskKey = Keypair.generate();
  const alice = Keypair.generate() /* long */, bob = Keypair.generate() /* short */;
  const lpFunderTok = await tokFor("lpFunder", lpFunder.publicKey, 12_000_000_000n);
  const lpAuthTok = await tokFor("lpAuth", lpAuth.publicKey);
  const aliceTok = await tokFor("alice", alice.publicKey, 2_000_000_000n), bobTok = await tokFor("bob", bob.publicKey, 2_000_000_000n);

  const MP: launcher.LaunchParams = { initPrice: 150_000_000n, imBps: 1000n, mmBps: 500n, liqFeeBps: 50n, tradeFeeBps: 10n, maxMoveBps: 50n, maxOi: 10_000_000_000n, maxStaleness: 600n, minMm: 1000n,
    fundingCfg: packFund(100n, 0n, 100n) }; // deadband 1 bp, base 0, cap 100 bps / 8 h, no premium decay
  const maxFundE6 = ((MP.fundingCfg! >> 32n) & 0xffffn) * 100n;
  const RELAY_TERMS = { maxSourceAge: launcher.CANON.maxAgeSecs, maxConfBps: 50n, ewmaAlphaBps: 0n, ewmaMaxDevBps: 500n, multBps: 10_000n, minFundDt: 1n };
  let MKT!: PublicKey, REC!: PublicKey, RELAYCFG!: PublicKey, RELAYPDA!: PublicKey, BUFPOOL!: PublicKey, CFG!: PublicKey, RCPDA!: PublicKey, LP!: PublicKey, RXL!: PublicKey, RXS!: PublicKey;
  const pfl: Record<string, PublicKey> = {};
  const root = feedRelay.deriveRelayRoot(RP_ID)[0];
  // the keeper's crank (permissionless): Pyth is refreshed first so the source is within maxSourceAge
  const crankIx = () => cc.feedRelay.crank({ cfg: RELAYCFG, market: MKT, source: SRC, relayPda: RELAYPDA, percolator: P, root });
  const relayCfg = async () => cc.getRelayCfg(RELAYCFG);
  const crankOnce = async (label: string, priceE6: bigint) => {
    await setPyth(j, SOL, priceE6);
    const before = await relayCfg(); const r = await j.send(label, [crankIx()]); const after = await relayCfg();
    const ev = log64(r.logs).filter((v) => v[0] === feedRelay.EVT_CRANK || v[0] === feedRelay.EVT_HOLD);
    return { sig: r.sig, landed: feedRelay.crankLanded(before, after), before, after, ev };
  };

  // ============================================================ 1. market through the Launcher in FeedRelay mode
  await run(1, "market", async () => {
    const lcfg = await cc.getLauncherCfg(LCFG);
    const rec = await j.newAcct(LP_ID, launcher.MARKET_RECORD_SIZE), mkt = await j.newAcct(P, 464), relay = await j.newAcct(RP_ID, feedRelay.RELAY_CFG_SIZE);
    MKT = mkt.key; REC = rec.key; RELAYCFG = relay.key; Object.assign(keys, { market: MKT, record: REC, relayCfg: RELAYCFG, relayRoot: root, launcherCfg: LCFG, srcFeed: SRC });
    const [split, splitBump] = cc.launcher.deriveSplitPda(REC);
    const [bufPool, bufBump] = deriveInsPool(IM, MKT, lcfg.bufCooldown, lcfg.bufDelay, 1); BUFPOOL = bufPool;
    const [relayPda, relayBump] = cc.feedRelay.deriveRelayPda(RELAYCFG); RELAYPDA = relayPda;
    const rootData = await cc.getRelayRoot(), rootIdx = rootData.entries.findIndex((e) => e.feedAccount.equals(SRC));
    const regData = await j.acct(lcfg.feedRegistry), regIdx = launcher.registryIndex(regData, SRC);
    j.check("S1.feed-registered", rootIdx >= 0 && regIdx >= 0 && rootData.entries[rootIdx].feedType === 1, `SOL shard-0 push feed ${SRC.toBase58().slice(0, 8)} is relay-root entry ${rootIdx} and launcher-registry entry ${regIdx} (Pyth type 1)`);
    // precondition for 'pays': derived from the formula, not observed
    const regime = feedRelay.fundingRegime(MP.initPrice, maxFundE6, MP.maxStaleness);
    j.check("S1.funding-regime-pays", regime === "pays", `fundingRegime(price ${MP.initPrice}, maxFundE6 ${maxFundE6}, maxStaleness ${MP.maxStaleness}) = ${regime}; G = ${feedRelay.fundingGapSlots(MP.initPrice, maxFundE6)} slot(s) per whole funding unit (cap 100 bps/8h at $150 => G = 1)`);
    await setPyth(j, SOL, MP.initPrice);
    const launch = cc.launcher.launchMarket({ cfg: LCFG, record: REC, creator: creator.publicKey, percolator: P, dex: DEX, market: MKT, mint: MINT, oracleAuth: relayPda, splitPda: split, bump: splitBump, bufBump,
      params: { ...MP, bufferAuth: bufPool }, oracleCfg: RELAYCFG, oracleBump: relayBump, oracleClass: 1 });
    const init = cc.feedRelay.initRelay({ cfg: RELAYCFG, percolator: P, source: SRC, guardian: lcfg.protocolOwner, feedOrMarket: MKT,
      params: { sourceType: feedRelay.SOURCE_PYTH_V2, mode: 1, feedId: FEED_ID, pdaBump: relayBump, rootIdx, ...RELAY_TERMS } });
    const pool = insInitPool(IM, { payer: funder.publicKey, market: MKT, dex: DEX, quoteMint: MINT, percolatorProgram: P, cooldownSlots: lcfg.bufCooldown, withdrawDelaySlots: lcfg.bufDelay, poolKind: 1 });
    await j.send("1a.create+launchMarket", [rec.ix, mkt.ix, relay.ix, launch], [rec.kp, mkt.kp, relay.kp, creator]);
    await j.send("1b.initRelay+bufferPool", [init, pool], [relay.kp]);
    const m0 = parseMarket(await j.acct(MKT));
    j.check("S1.launch-bound", m0.oracleAuth.equals(relayPda) && m0.rewardRecipient.equals(split) && m0.fundingCfg === MP.fundingCfg && m0.statusName === "Active" && m0.markPrice === MP.initPrice && m0.tradeFeeBps === MP.tradeFeeBps,
      `market oracleAuth = PDA["frly", relayCfg], rewardRecipient = launcher split PDA, fundingCfg ${m0.fundingCfg} (cap ${m0.maxFund8hBps} bps/8h), initial mark ${m0.markPrice}`);
    // honest flow (launcher spec "[Crank, Activate] in ONE transaction"): the first crank syncs the empty market, Activate then sees mark == source
    await setPyth(j, SOL, MP.initPrice);
    const act = cc.launcher.activate({ cfg: LCFG, record: REC, market: MKT, adapterCfg: RELAYCFG, bufPool, registry: lcfg.feedRegistry, legs: [{ feed: SRC, idx: regIdx }] });
    const before = await relayCfg();
    await j.send("1c.crank+activate (one tx)", [crankIx(), act]);
    const after = await relayCfg();
    j.check("S1.first-crank-landed", feedRelay.crankLanded(before, after) && after.crankCount === 1n, `relay crankCount ${before.crankCount} -> ${after.crankCount} in the activation tx`);
    // isOurMarket through the SDK's findMarketRecord (real 12-arg form: record, cfg, registry, oracle cfg, market + owner, live feeds, clock)
    const [hit] = await cc.findMarketRecord(MKT);
    j.check("S1.isOurMarket", !!hit && hit.verdict.ours === true && hit.verdict.listable === true && hit.verdict.verified === true && hit.record.verified === 2 && hit.record.oracleClass === 1,
      `findMarketRecord: ours ${hit?.verdict.ours} listable ${hit?.verdict.listable} verified ${hit?.verdict.verified} (${hit?.verdict.why ?? "no refusal"}); record.verified ${hit?.record.verified} (2 = relay class), oracleClass ${hit?.record.oracleClass}`);
    const rc = await relayCfg();
    j.check("S1.relay-cfg", rc.version === feedRelay.RELAY_VERSION && rc.mode === 1 && rc.market.equals(MKT) && rc.guardian.equals(lcfg.protocolOwner) && rc.sourceAccount.equals(SRC) && rc.percolator.equals(P) && rc.rootIdx === rootIdx,
      `relay cfg v${rc.version} mode ${rc.mode} bound to market, Core, guardian = launcher protocolOwner, source ${rc.sourceAccount.toBase58().slice(0, 8)}, root idx ${rc.rootIdx}`);
  });

  // ============================================================ 2. participants: LP + two traders, portfolios and deposits (SDK)
  const LP_DEP = 10_000_000_000n, RX_DEP = 5_000_000n, TR_DEP = 2_000_000_000n;
  await run(2, "participants", async () => {
    // RC accounts are created in step 3; the two traders here. Core portfolios + deposits go through LeanClient.
    for (const [nm, kp, tok] of [["alice", alice, aliceTok], ["bob", bob, bobTok]] as const) {
      const p = Keypair.generate(); pfl[nm] = p.publicKey; keys[`pfl-${nm}`] = p.publicKey; keys[`tok-${nm}`] = tok;
      const before = { vault: await tokBal(VAULT), dex: parseDex(await j.acct(DEX)) };
      await j.send(`2.${nm}.createPortfolio`, [...(await lean.createPortfolio({ owner: kp.publicKey, portfolio: p.publicKey, payer: funder.publicKey })), SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: kp.publicKey, lamports: 10_000_000 })], [p, kp]);
      await j.send(`2.${nm}.deposit`, await lean.deposit({ portfolio: p.publicKey, depositor: kp.publicKey, sourceToken: tok, amount: TR_DEP }), [kp]);
      const pf = await lean.getPortfolio(p.publicKey), after = { vault: await tokBal(VAULT), dex: parseDex(await j.acct(DEX)) };
      j.check(`S2.${nm}.deposit`, pf!.capital === TR_DEP && pf!.owner.equals(kp.publicKey) && after.vault - before.vault === TR_DEP && after.dex.totalCapital - before.dex.totalCapital === TR_DEP && (await tokBal(tok)) === 0n,
        `portfolio capital ${pf!.capital} == deposit ${TR_DEP}; vault token balance +${after.vault - before.vault}; Dex.totalCapital +${after.dex.totalCapital - before.dex.totalCapital}; trader token account drained to ${await tokBal(tok)}`);
    }
  });

  // ============================================================ 3. RC v8: InitRisk + 2 receivers + LP provision + opens
  const dials = { lambdaBps: 10_000n, kinkBps: 5_000n, utilMaxBps: 200n, spreadBps: 20n, lLaunch: 200n, thr: [5_000_000_000n, 20_000_000_000n, 100_000_000_000n] as [bigint, bigint, bigint], lev: [300n, 600n, 1000n] as [bigint, bigint, bigint],
    epochSlots: 12n, minAgeSlots: 0n, reportTtl: 216_000n, nFloorAtoms: 200_000_000n, venueMode: 0, attMaxTier: 1, riskAuth: riskAuth.publicKey, lpAuth: lpAuth.publicKey, riskKey: riskKey.publicKey };
  const fills: { who: string; qty: bigint; px: bigint; mark: bigint; buys: boolean; sig: string }[] = [];
  const open: Record<string, { entryMark: bigint; qty: bigint; spreadFee: bigint; eq0: bigint; entryF: bigint }> = {};
  const eqOf = (p: any) => p.capital + p.totalLockedMm + p.legs.reduce((a: bigint, l: any) => a + l.posPnl, 0n);
  const rcAccts = () => ({ cfg: CFG, percolator: P, dex: DEX, market: MKT, lpPortfolio: LP, rxLong: RXL, rxShort: RXS, rcPda: RCPDA });
  const refreshHeld = async () => { const out = []; for (const k of [LP, RXL, RXS]) if ((await lean.getPortfolio(k))!.legs.some((l) => l.sideName !== "flat")) out.push(refreshLeg(P, { dex: DEX, market: MKT, portfolio: k })); return out; };
  await run(3, "risk-controller+opens", async () => {
    const cfg = await j.newAcct(RC_ID, riskController.RC_CFG_SIZE), lp = await j.newAcct(P, 976), xl = await j.newAcct(P, 976), xs = await j.newAcct(P, 976);
    CFG = cfg.key; LP = lp.key; RXL = xl.key; RXS = xs.key;
    const [pda, bump] = cc.riskController.deriveRcPda(CFG); RCPDA = pda;
    Object.assign(keys, { rcCfg: CFG, lp: LP, rxL: RXL, rxS: RXS });
    await j.send("3.InitRisk", [cfg.ix, lp.ix, cc.riskController.initRisk({ cfg: CFG, payer: creator.publicKey, percolator: P, dex: DEX, market: MKT, lpPortfolio: LP, rcPda: RCPDA, bump, dials, launcherRecord: REC })], [cfg.kp, lp.kp, creator]);
    await j.send("3.InitReceiver x2", [xl.ix, xs.ix, cc.riskController.initRx({ cfg: CFG, percolator: P, dex: DEX, rx: RXL, rcPda: RCPDA, long: true }), cc.riskController.initRx({ cfg: CFG, percolator: P, dex: DEX, rx: RXS, rcPda: RCPDA, long: false })], [xl.kp, xs.kp]);
    const rcfg = await cc.getRiskCfg(CFG);
    let bound = true; try { riskController.assertCfgBound(rcfg, { percolator: P, dex: DEX, market: MKT }); } catch { bound = false; }
    j.check("S3.rc-cfg-bound", bound && rcfg.version === riskController.RC_CFG_VERSION && rcfg.rxLong.equals(RXL) && rcfg.rxShort.equals(RXS) && rcfg.lpPortfolio.equals(LP) && rcfg.lpAuth.equals(lpAuth.publicKey) && rcfg.marketId === parseMarket(await j.acct(MKT)).marketId,
      `RC cfg v${rcfg.version} bound to Core, dex, market ${MKT.toBase58().slice(0, 8)} (id ${rcfg.marketId}), LP ${LP.toBase58().slice(0, 8)}, receivers set by InitReceiver`);
    // LP provision: LP capital 10,000 USDC, each receiver 5 USDC (the receivers' gate needs IM(leg+4 atoms)+fee, RiskController.lean header / risk-spec 2.11)
    const before = { vault: await tokBal(VAULT), dex: parseDex(await j.acct(DEX)) };
    await j.send("3.LP provision", [...(await lean.deposit({ portfolio: LP, depositor: lpFunder.publicKey, sourceToken: lpFunderTok, amount: LP_DEP })), ...(await lean.deposit({ portfolio: RXL, depositor: lpFunder.publicKey, sourceToken: lpFunderTok, amount: RX_DEP })), ...(await lean.deposit({ portfolio: RXS, depositor: lpFunder.publicKey, sourceToken: lpFunderTok, amount: RX_DEP }))], [lpFunder]);
    const after = { vault: await tokBal(VAULT), dex: parseDex(await j.acct(DEX)) }, lpp = (await lean.getPortfolio(LP))!;
    j.check("S3.lp-provision", lpp.capital === LP_DEP && (await lean.getPortfolio(RXL))!.capital === RX_DEP && (await lean.getPortfolio(RXS))!.capital === RX_DEP && after.vault - before.vault === LP_DEP + 2n * RX_DEP,
      `LP capital ${lpp.capital} == ${LP_DEP}, receivers ${RX_DEP} each; vault +${after.vault - before.vault} == ${LP_DEP + 2n * RX_DEP}`);
    // the relay must be fresh before trading (Core checkOracleFresh, maxStaleness 600 slots)
    const c = await crankOnce("3.crank-before-trades", MP.initPrice);
    j.check("S3.crank-empty-market", c.landed, `crank on the empty market landed (crankCount ${c.before.crankCount} -> ${c.after.crankCount})`);

    // ---- opens: Bob short Q in one fill, then Alice long Q in 4 fills (each fill is its own RC trade tx, no crank between => one entry K)
    const Q = 10n * U, FILLS = 4n;
    const trade = async (who: "alice" | "bob", buys: boolean, qty: bigint) => {
      const kp = who === "alice" ? alice : bob, mBefore = parseMarket(await j.acct(MKT)), dBefore = parseDex(await j.acct(DEX));
      const tBefore = (await lean.getPortfolio(pfl[who]))!, lpBefore = (await lean.getPortfolio(LP))!;
      const r = await j.send(`3.trade ${who} ${buys ? "buy" : "sell"} ${fx(qty)}`, [cc.riskController.trade({ ...rcAccts(), takerPortfolio: pfl[who], takerOwner: kp.publicKey, takerBuys: buys, qty })], [kp]);
      const ev = log64(r.logs).filter((v) => v[0] === BigInt(riskController.EVT_FILL) && (v[4] === 0n || v[4] === 1n)).pop();
      const mark = mBefore.markPrice, uf = riskController.utilFee(qty, riskController.nCap(lpBefore.capital + lpBefore.totalLockedMm, dials.lambdaBps, mark), dials.kinkBps, dials.utilMaxBps);
      const feeBps = dials.spreadBps + uf; // quotePx (RiskController.lean): mark +/- (spread + util fee) bps, inside Core's exec clamp
      const pxExp = buys ? cdiv(mark * (10_000n + feeBps), 10_000n) : (mark * (10_000n - feeBps)) / 10_000n;
      const slip = (mark * (MP.imBps - MP.mmBps)) / 10_000n, pxExpC = buys ? (pxExp > mark + slip ? mark + slip : pxExp) : (pxExp + slip < mark ? mark - slip : pxExp);
      j.check(`S3.fill.${who}.px`, !!ev && ev[1] === qty && ev[2] === pxExpC && ev[3] === uf && (ev[4] === 1n) === buys, `EVT_FILL qty ${ev?.[1]} px ${ev?.[2]} utilFee ${ev?.[3]} vs derived qty ${qty} px ${pxExpC} (mark ${mark} ${buys ? "+" : "-"} ${feeBps} bps) utilFee ${uf}`);
      const tAfter = (await lean.getPortfolio(pfl[who]))!, dAfter = parseDex(await j.acct(DEX)), mAfter = parseMarket(await j.acct(MKT));
      const spread = cdiv(qty * (pxExpC > mark ? pxExpC - mark : mark - pxExpC), U), fee = cdiv(cdiv(qty * mark, U) * MP.tradeFeeBps, 10_000n);
      const d = eqOf(tAfter) - eqOf(tBefore);
      j.check(`S3.fill.${who}.taker-pays-spread+fee`, d === -(spread + fee), `taker equity ${eqOf(tBefore)} -> ${eqOf(tAfter)} (Δ ${d}) == -(execution spread ${spread} + Core trade fee ${fee}) [Kernels.applyExecSpread, computeMarginReq]`);
      fills.push({ who, qty, px: ev![2], mark, buys, sig: r.sig });
      open[who] ??= { entryMark: mark, qty: 0n, spreadFee: 0n, eq0: eqOf(tBefore), entryF: oracleFundingNetE6(mBefore, MP.initPrice) ?? 0n };
      open[who].qty += qty; open[who].spreadFee += spread + fee;
      return { mBefore, mAfter, dBefore, dAfter, tBefore, tAfter, spread, fee, ev };
    };
    const t1 = await trade("bob", false, Q);
    j.check("S3.bob.position", (() => { const l = t1.tAfter.legs.find((x) => x.market.equals(MKT)); return !!l && l.sideName === "short" && l.rawBasis === Q; })() && t1.mAfter.oiShort === Q && t1.mAfter.oiLong === Q,
      `Bob leg ${t1.tAfter.legs[0]?.sideName} raw ${t1.tAfter.legs[0]?.rawBasis} == ${Q}; market OI long ${t1.mAfter.oiLong} short ${t1.mAfter.oiShort} == ${Q} (LP took the other side)`);
    j.check("S3.fees->F", t1.dAfter.totalRewards - t1.dBefore.totalRewards === 2n * t1.fee && t1.mAfter.rewardAccrued - t1.mBefore.rewardAccrued === 2n * t1.fee,
      `open vs flat LP (Core mode 0): both sides pay ${t1.fee}: Dex.totalRewards +${t1.dAfter.totalRewards - t1.dBefore.totalRewards}, market.rewardAccrued +${t1.mAfter.rewardAccrued - t1.mBefore.rewardAccrued} == 2 x fee ${2n * t1.fee} (100% of trade fees to the market reward bucket)`);
    for (let i = 0n; i < FILLS; i++) await trade("alice", true, Q / FILLS);
    const mm = parseMarket(await j.acct(MKT)), al = (await lean.getPortfolio(pfl.alice))!, lpp2 = (await lean.getPortfolio(LP))!, lg = al.legs.find((l) => l.market.equals(MKT))!;
    j.check("S3.alice.position", lg.sideName === "long" && lg.rawBasis === Q && mm.oiLong === Q && mm.oiShort === Q, `Alice long raw ${lg.rawBasis} == ${Q}; market OI long ${mm.oiLong} short ${mm.oiShort} == ${Q} after 4 fills of ${fx(Q / FILLS)}`);
    const lpLeg = lpp2.legs.find((l) => l.market.equals(MKT) && l.sideName !== "flat");
    j.info("S3.lp-state", `LP leg ${lpLeg ? lpLeg.sideName + " " + lpLeg.rawBasis : "flat"}, capital ${lpp2.capital}, lockedMm ${lpp2.totalLockedMm}`);
    // lock (Core): the leg's lockedMm = max(minMm, ceil(ceil(eff*mark/1e6)*mmBps/1e4))
    const mmExp = (q: bigint) => { const r = cdiv(cdiv(q * mm.markPrice, U) * MP.mmBps, 10_000n); return r < MP.minMm ? MP.minMm : r; };
    const bl = (await lean.getPortfolio(pfl.bob))!.legs[0];
    j.check("S3.locks", lg.lockedMm === mmExp(Q) && bl.lockedMm === mmExp(Q), `lockedMm Alice ${lg.lockedMm}, Bob ${bl.lockedMm} == max(minMm ${MP.minMm}, ceil(ceil(${Q} x mark ${mm.markPrice} / 1e6) x mmBps ${MP.mmBps} / 1e4)) = ${mmExp(Q)}`);
    const prem = premOf(await j.acct(MKT));
    // independent premium: each fill blends toward the biased sample by min(25%, qty/oiRef) (Kernels.fillPremium, MAX_PREM_WEIGHT_E6 250000)
    {
      const blend = (cur: bigint, sample: bigint, w: bigint) => (sample >= cur ? cur + ((sample - cur) * w) / U : cur - ((cur - sample) * w) / U);
      let p = PREM_ZERO; const cap = MP.maxMoveBps * 100n;
      for (const f of fills) { const diff = f.px >= f.mark ? f.px - f.mark : f.mark - f.px, raw = (diff * U) / f.mark, mag = raw < cap ? raw : cap; const oiRef = f.who === "bob" ? f.qty : Q; const w0 = (f.qty * U) / oiRef, w = w0 < 250_000n ? w0 : 250_000n; p = blend(p, f.px >= f.mark ? PREM_ZERO + mag : PREM_ZERO - mag, w); }
      j.check("S3.premium-model", p === prem, `Market.premiumEwma ${prem} == model of ${fills.length} fills (sample = exec-vs-mark premium, weight min(25%, qty/oiRef), Kernels.fillPremium) = ${p}`);
    }
    j.info("S3.premium", `Market.premiumEwma ${prem} = PREM_ZERO ${prem >= PREM_ZERO ? "+" : "-"} ${abs(prem - PREM_ZERO)} E6 (positive: mark above index => longs pay)`);
  });


  // ============================================================ LPW: the app's lpWithdraw code against the real chain (RC option B ELF)
  const deploymentJson = JSON.parse(JSON.stringify(manifest));
  const leanDep = deploymentFromManifest(leanManifestFromStack(deploymentJson) as never);
  const adapter = new LeanAdapter(conn, leanDep);
  const dep = addonDeploymentFromStack(deploymentJson);
  const ctx = { conn, lean: adapter, dep } as never;
  const lpAta = getAssociatedTokenAddressSync(MINT, lpAuth.publicKey);
  const sentSigs: string[] = [];
  const sender = async ({ plan }: { plan: { label: string; instructions: any[]; signers: Keypair[] } }) => { const r = await j.send(plan.label, plan.instructions, [lpAuth, ...plan.signers]); sentSigs.push(r.sig); return r.sig; };
  const flowDeps = { ctx, wallet: { publicKey: lpAuth.publicKey }, sender, sleep: async () => {} } as never;
  const cfgOf = async () => cc.getRiskCfg(CFG);
  const capOf = async (k: PublicKey) => (await lean.getPortfolio(k))!.capital;
  const ataBal = async () => tokBal(lpAta);
  const liq = () => readLiquidity(ctx, { market: MKT, cfgAddress: CFG, wallet: lpAuth.publicKey });

  await run(10, "lpw-setup", async () => {
    await j.send("10.fund lpAuth SOL + ATA", [SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: lpAuth.publicKey, lamports: 50_000_000 })]);
    await createAssociatedTokenAccount(conn, funder, MINT, lpAuth.publicKey, { commitment: "confirmed" });
    tracked.set("lpAuthAta", lpAta);
    const st = await liq();
    j.check("L10.state", st.locked && st.recordsOpen > 0n && st.status === 0 && st.books.length === 3 && st.books[0].capital === (await capOf(LP)) && st.books[0].capital >= LP_DEP && st.books[1].capital === RX_DEP && st.books[2].capital === RX_DEP && st.lpAuth.equals(lpAuth.publicKey),
      `readLiquidity: locked ${st.locked}, records ${st.recordsOpen}, ${st.statusName}, LP ${st.books[0]?.capital}, rx ${st.books[1]?.capital}/${st.books[2]?.capital}, lpAuth is the signer`);
  });

  await run(11, "lpw-locked", async () => {
    const before = { ata: await ataBal(), lp: await capOf(LP), sigs: sentSigs.length };
    const c = await checkWithdraw(ctx, { owner: lpAuth.publicKey, cfgAddress: CFG, src: 0, amount: 1n, destBefore: before.ata });
    j.check("L11.sim-refuses-1036", !c.ok && c.code === 1036 && /open positions on this active market/.test(c.text), `simulation of 1 atom from the LP: ${c.ok ? "OK?!" : `code ${c.code}: ${c.text}`}`);
    const half = await checkWithdraw(ctx, { owner: lpAuth.publicKey, cfgAddress: CFG, src: 0, amount: LP_DEP / 2n, destBefore: before.ata });
    j.check("L11.sim-refuses-half", !half.ok && half.code === 1036, `simulation of half the LP: code ${!half.ok && half.code}`);
    let refusal: any = null;
    try { await lpWithdrawFlow(flowDeps, { cfgAddress: CFG, src: 0, amount: LP_DEP }); } catch (e) { refusal = e; }
    j.check("L11.flow-refuses-before-prompt", refusal instanceof EngineRefusal && refusal.code === 1036 && sentSigs.length === before.sigs && (await ataBal()) === before.ata && (await capOf(LP)) === before.lp,
      `flow threw ${refusal?.constructor?.name} ${refusal?.code}; no transaction sent (${sentSigs.length} sent); token balance ${await ataBal()} == ${before.ata}; LP capital ${await capOf(LP)} == ${before.lp}`);
    let wrong: any = null;
    try { await planLpWithdraw(ctx, { owner: alice.publicKey, cfgAddress: CFG, src: 0, amount: 1n }); } catch (e) { wrong = e; }
    j.check("L11.wrong-wallet", /LP authority/.test(String(wrong?.message)), `a wallet that is not the LP authority: "${wrong?.message}"`);
    // the receivers are not held by the records lock: the LP authority can take from them what their own gate allows
    const parsed = await readParsedBooks(ctx, await liq());
    const prop = proposeMax(ctx, await liq(), 1, parsed);
    j.info("L11.rx-long-proposal", `model headroom for the long settlement account ${prop} of ${RX_DEP}`);
  });

  await run(12, "lpw-holders-close", async () => {
    for (const who of ["bob", "alice"] as const) {
      const kp = who === "alice" ? alice : bob;
      await crankOnce(`12.${who}.crank`, MP.initPrice);
      const exit = await cc.buildRiskFullExit({ program: RC_ID, ...rcAccts(), holderPortfolio: pfl[who], holderOwner: kp.publicKey, topUp: { vault: V, sourceToken: tracked.get(who)! } });
      await j.send(`12.${who}.fullExit`, exit.ixs, [kp]);
    }
    const m = parseMarket(await j.acct(MKT)), cfg = await cfgOf(), st = await liq();
    j.check("L12.records-closed", m.oiLong === 0n && m.oiShort === 0n && cfg.rcLong === 0n && cfg.rcShort === 0n && !st.locked, `OI ${m.oiLong}/${m.oiShort}; records ${cfg.rcLong}/${cfg.rcShort}; locked ${st.locked}; LP ${await capOf(LP)}`);
  });

  await run(13, "lpw-partial", async () => {
    const lp0 = await capOf(LP), a0 = await ataBal(), st = await liq();
    const X = lp0 / 4n;
    const c = await checkWithdraw(ctx, { owner: lpAuth.publicKey, cfgAddress: CFG, src: 0, amount: X, destBefore: a0 });
    j.check("L13.sim-pays-X", c.ok && c.receives === X, `simulated receive ${c.ok ? c.receives : c.text} == X ${X}`);
    const nSigs = sentSigs.length;
    const r = await lpWithdrawFlow(flowDeps, { cfgAddress: CFG, src: 0, amount: X });
    const lp1 = await capOf(LP), a1 = await ataBal();
    j.check("L13.exact", r.received === X && a1 - a0 === X && lp0 - lp1 === X && sentSigs.length === nSigs + 1 && c.ok && c.receives === r.received,
      `partial: wallet +${a1 - a0} == X ${X} == simulated ${c.ok ? c.receives : "-"}; LP capital ${lp0} -> ${lp1} (-${lp0 - lp1}); flow received ${r.received}; ${sentSigs.length - nSigs} tx`);
    void st;
  });

  await run(14, "lpw-full-exit", async () => {
    const lp0 = await capOf(LP), a0 = await ataBal(), st = await liq();
    const parsed = await readParsedBooks(ctx, st);
    const prop = proposeMax(ctx, st, 0, parsed);
    const f = await findMaxWithdraw(ctx, { owner: lpAuth.publicKey, cfgAddress: CFG, src: 0, proposed: prop, destBefore: a0 });
    j.check("L14.max-found", !!f.best && f.best.ok && f.best.amount === lp0, `proposal ${prop} of LP ${lp0}; best simulated ${f.best?.ok ? f.best.amount : "none"} in ${f.sims} sim(s)`);
    const r = await lpWithdrawFlow(flowDeps, { cfgAddress: CFG, src: 0, amount: f.best!.amount });
    const lp1 = await capOf(LP), a1 = await ataBal();
    j.check("L14.exact", a1 - a0 === lp0 && lp1 === 0n && r.received === lp0, `full exit: wallet +${a1 - a0} == LP capital ${lp0}; LP capital now ${lp1}`);
  });

  await run(15, "lpw-settlement-accounts", async () => {
    for (const src of [1, 2] as const) {
      const book = src === 1 ? RXL : RXS, b0 = await capOf(book), a0 = await ataBal();
      const st = await liq(), parsed = await readParsedBooks(ctx, st);
      const prop = proposeMax(ctx, st, src, parsed);
      const f = await findMaxWithdraw(ctx, { owner: lpAuth.publicKey, cfgAddress: CFG, src, proposed: prop, destBefore: a0 });
      j.check(`L15.max-found-${src}`, !!f.best && f.best.ok && f.best.amount > 0n, `settlement ${src}: balance ${b0}, proposal ${prop}, best simulated ${f.best?.ok ? f.best.amount : "none"} (${f.sims} sims)`);
      const r = await lpWithdrawFlow(flowDeps, { cfgAddress: CFG, src, amount: f.best!.amount });
      const b1 = await capOf(book), a1 = await ataBal();
      j.check(`L15.exact-${src}`, a1 - a0 === f.best!.amount && b0 - b1 === f.best!.amount && r.received === f.best!.amount, `settlement ${src}: wallet +${a1 - a0} == ${f.best!.amount}; account ${b0} -> ${b1}`);
    }
  });

  const failed = finish();
  process.exit(failed ? 1 : 0);
}
main().catch((e) => { console.error("FATAL", e?.message ?? e); process.exit(1); });
