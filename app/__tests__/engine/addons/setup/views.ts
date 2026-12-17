/**
 * DEPLOYMENT fixtures for the market-limits views (admin, signed by the funder = upgrade authority). Markets are created through Core
 * directly (not through the launcher):
 *   (a) a FeedRelay mode-1 market (oracleAuth = PDA["frly", cfg]) + a mock Pyth price source (surfnet_setAccount cheatcode, like
 *       feedrelay-e2e relay1Market) + two funded users trading P2P at an exec price off the mark to build Core's premium;
 *   (b) RiskController markets (risk-e2e mkInit): market + InitRisk + LP funding (Core DepositCollateral is permissionless).
 * Returns its part of the AddonDeployment manifest plus the addresses the journey needs. User steps do NOT live here.
 */
import {
  ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, sendAndConfirmTransaction,
} from "@solana/web3.js";
import { createAccount as createTokAccount, mintTo } from "@solana/spl-token";
import {
  MARKET_SIZE, PORTFOLIO_SIZE, TRADE_MODE, companions, PRICE_UPDATE_V2_DISC, parsePriceUpdateV2, deploymentFromManifest, deriveDexVault,
  createMarket, initPortfolio, depositCollateral, trade as coreTrade,
} from "@percolator/lean";
import { RELAY_CFG_SIZE, SOURCE_PYTH_V2, initRelay, deriveRelayPda, crank as relayCrank } from "@/lib/engine/addons/vendor/feedrelay";
import { RC_CFG_SIZE, deriveRcPda, initRisk, type Dials } from "@/lib/engine/addons/vendor/risk";
import { retry, sleep, type Stack } from "../harness";

export const MOCK_PYTH = new PublicKey("DfXeMgWFAVMqXewt1CBSu1wVjXvN79uaj8yvaemQnEcG");
const FEED_ID = Buffer.from(companions.launcher.PYTH_DEVNET_FEEDS.BTC.feedId, "hex");
export const packFund = (dead: bigint, base: bigint, cap: bigint, decay = 0n) => base | (dead << 16n) | (cap << 32n) | (decay << 48n);

const MARKET_PARAMS = { initPrice: 100_000_000n, imBps: 500n, mmBps: 250n, liqFeeBps: 50n, tradeFeeBps: 2n, maxMoveBps: 5n, maxOi: 10_000_000_000n, maxStaleness: 600n, minMm: 1000n };

function mockPythBytes(a: { authority: PublicKey; priceE6: bigint; confE6: bigint; publishTime: bigint; postedSlot: bigint }): Buffer {
  const d = Buffer.alloc(133), price = a.priceE6 * 100n, conf = a.confE6 * 100n;
  d.writeBigUInt64LE(PRICE_UPDATE_V2_DISC, 0); a.authority.toBuffer().copy(d, 8); d[40] = 1; FEED_ID.copy(d, 41);
  d.writeBigInt64LE(price, 73); d.writeBigUInt64LE(conf, 81); d.writeInt32LE(-8, 89);
  d.writeBigInt64LE(a.publishTime, 93); d.writeBigInt64LE(a.publishTime - 1n, 101); d.writeBigInt64LE(price, 109); d.writeBigUInt64LE(conf, 117); d.writeBigUInt64LE(a.postedSlot, 125);
  const back = parsePriceUpdateV2(d);
  if (!back.full || back.priceE6 !== a.priceE6) throw new Error("mockPythBytes: does not parse back");
  return d;
}
async function clusterClock(s: Stack) {
  const slot = await s.conn.getSlot("confirmed");
  let t: number | null = null;
  for (const x of [slot, slot - 2, slot - 8]) { t = await s.conn.getBlockTime(x).catch(() => null); if (t) break; }
  if (!t) throw new Error("no block time");
  return { slot: BigInt(slot), unixTs: BigInt(Math.floor(Date.now() / 1000) + (t - Math.floor(Date.now() / 1000)) - 1) };
}
/** (re)write the mock Pyth source with `priceE6` published "now" on the cluster clock (local simnet only: surfnet_setAccount) */
export async function writeSource(s: Stack, src: PublicKey, priceE6: bigint) {
  const { slot, unixTs } = await clusterClock(s);
  const data = Buffer.concat([mockPythBytes({ authority: s.funder.publicKey, priceE6, confE6: (priceE6 * 4n) / 10_000n, publishTime: unixTs, postedSlot: slot - 1n }), Buffer.alloc(67)]);
  const r = await fetch((s.conn as unknown as { rpcEndpoint: string }).rpcEndpoint, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "surfnet_setAccount", params: [src.toBase58(), { lamports: 2_000_000, data: data.toString("hex"), owner: MOCK_PYTH.toBase58(), executable: false, rent_epoch: 0 }] }) });
  const j = (await r.json()) as { error?: unknown };
  if (j.error) throw new Error(`surfnet_setAccount: ${JSON.stringify(j.error)}`);
}

export interface ViewsSetup {
  /** the manifest part */
  manifest: { feedRelay: string; risk: { program: string; cfgs: string[] } };
  relay: { market: PublicKey; cfg: PublicKey; pda: PublicKey; source: PublicKey; guardian: Keypair; pair: Pair; fundingCfg: bigint; multBps: bigint };
  /** a Core market with a funding cap but NO relay (oracleAuth = a plain key): "flat" */
  noRelay: { market: PublicKey };
  /** a Core market created without a funding cap: "none" */
  noFunding: { market: PublicKey };
  rc: { market: PublicKey; cfg: PublicKey; lp: PublicKey; riskAuth: Keypair };
  rcYoung: { market: PublicKey; cfg: PublicKey; lp: PublicKey; minAgeSlots: bigint };
  /** RC market with 60 units of P2P open interest already on it */
  rcFull: { market: PublicKey; cfg: PublicKey; lp: PublicKey; pair: Pair };
}
export interface Pair { a: Keypair; b: Keypair; pa: PublicKey; pb: PublicKey }

export async function setupViews(s: Stack, o: { fundingCfg?: bigint; multBps?: bigint; lpDeposit?: bigint; youngAgeSlots?: bigint } = {}): Promise<ViewsSetup> {
  const { conn, funder } = s, dep = deploymentFromManifest(s.leanManifest);
  const P = dep.programs.percolator, DEX = dep.dex, MINT = dep.quoteMint, RP = s.programs.feed_relay.programId, RCP = s.programs.risk_controller.programId;
  const V = { dex: DEX, mint: MINT, vault: deriveDexVault(P, DEX)[0] };
  const send = (ixs: TransactionInstruction[], signers: Keypair[] = []) =>
    retry(() => sendAndConfirmTransaction(conn, new Transaction().add(ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), ...ixs), [funder, ...signers.filter((k) => !k.publicKey.equals(funder.publicKey))], { commitment: "confirmed" }));
  const newAcct = async (owner: PublicKey, size: number) => {
    const kp = Keypair.generate();
    return { kp, ix: SystemProgram.createAccount({ fromPubkey: funder.publicKey, newAccountPubkey: kp.publicKey, lamports: await conn.getMinimumBalanceForRentExemption(size), space: size, programId: owner }) };
  };
  const tokFor = async (owner: PublicKey, amt = 0n) => { const t = await retry(() => createTokAccount(conn, funder, MINT, owner, Keypair.generate(), { commitment: "confirmed" })); if (amt) await retry(() => mintTo(conn, funder, MINT, t, funder, amt)); return t; };
  const [guardian, rewardKey, oracleKey, riskAuth, lpAuth, riskKey, lpFunder] = Array.from({ length: 7 }, () => Keypair.generate());
  const fundingCfg = o.fundingCfg ?? packFund(100n, 0n, 100n), multBps = o.multBps ?? 10_000n;
  await send([SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: guardian.publicKey, lamports: 20_000_000 })]);

  // ---- (a) relay mode 1
  const rcfg = await newAcct(RP, RELAY_CFG_SIZE), rmkt = await newAcct(P, MARKET_SIZE), src = Keypair.generate();
  const [pda, bump] = deriveRelayPda(RP, rcfg.kp.publicKey);
  await writeSource(s, src.publicKey, 100_000_000n);
  await send([
    rcfg.ix, rmkt.ix,
    createMarket(P, { dex: DEX, market: rmkt.kp.publicKey, mint: MINT, oracleAuth: pda, params: { ...MARKET_PARAMS, fundingCfg, rewardRecipient: rewardKey.publicKey } }),
    initRelay(RP, { cfg: rcfg.kp.publicKey, percolator: P, source: src.publicKey, guardian: guardian.publicKey, feedOrMarket: rmkt.kp.publicKey,
      params: { sourceType: SOURCE_PYTH_V2, mode: 1, maxSourceAge: 60n, maxConfBps: 50n, feedId: FEED_ID, pdaBump: bump, ewmaAlphaBps: 0n, ewmaMaxDevBps: 500n, multBps } }),
  ], [rcfg.kp, rmkt.kp]);
  const relayMarket = rmkt.kp.publicKey, relayCfg = rcfg.kp.publicKey;
  const crankIx = () => relayCrank(RP, { cfg: relayCfg, market: relayMarket, source: src.publicKey, relayPda: pda, percolator: P });
  await writeSource(s, src.publicKey, 100_000_000n);
  // v2 crank gate: a price-unchanged crank before minFundDt (10 slots) is refused (971), so wait it out
  const s0 = await conn.getSlot("confirmed"); while ((await conn.getSlot("confirmed")) < s0 + 14) await sleep(300);
  await send([crankIx()]); // empty-market crank
  // two funded traders open at exec 4 bps above the mark: Core's premium builds on fee-charging opens
  const mk = async (): Promise<Pair> => {
    const a = Keypair.generate(), b = Keypair.generate();
    const at = await tokFor(a.publicKey, 1_000_000_000n), bt = await tokFor(b.publicKey, 1_000_000_000n);
    const pa = await newAcct(P, PORTFOLIO_SIZE), pb = await newAcct(P, PORTFOLIO_SIZE);
    await send([pa.ix, initPortfolio(P, { dex: DEX, portfolio: pa.kp.publicKey, owner: a.publicKey }), pb.ix, initPortfolio(P, { dex: DEX, portfolio: pb.kp.publicKey, owner: b.publicKey })], [pa.kp, a, pb.kp, b]);
    await send([SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: a.publicKey, lamports: 50_000_000 }), SystemProgram.transfer({ fromPubkey: funder.publicKey, toPubkey: b.publicKey, lamports: 50_000_000 })]); // fee + coverage-record rent if they trade through the RC
    await send([depositCollateral(P, V, { portfolio: pa.kp.publicKey, depositor: a.publicKey, sourceToken: at, amount: 500_000_000n }), depositCollateral(P, V, { portfolio: pb.kp.publicKey, depositor: b.publicKey, sourceToken: bt, amount: 500_000_000n })], [a, b]);
    return { a, b, pa: pa.kp.publicKey, pb: pb.kp.publicKey };
  };
  const pair = await mk(), Q = 10_000_000n, execP = (100_000_000n * 10_004n) / 10_000n;
  for (let i = 0; i < 4; i++) {
    for (let k = 0; ; k++) {
      try {
        await send([coreTrade(P, { dex: DEX, market: relayMarket, longPortfolio: pair.pa, longOwner: pair.a.publicKey, shortPortfolio: pair.pb, shortOwner: pair.b.publicKey, mode: TRADE_MODE.OPEN, qty: Q / 4n, execPrice: execP })], [pair.a, pair.b]);
        break;
      } catch (e) { if (k >= 3) throw e; await sleep(700); } // same-slot oracle refusal etc.
    }
  }

  // ---- markets without a relay
  const plain = async (fc: bigint | undefined) => {
    const m = await newAcct(P, MARKET_SIZE);
    await send([m.ix, createMarket(P, { dex: DEX, market: m.kp.publicKey, mint: MINT, oracleAuth: oracleKey.publicKey, params: { ...MARKET_PARAMS, maxStaleness: 9000n, fundingCfg: fc, rewardRecipient: rewardKey.publicKey } })], [m.kp]);
    return m.kp.publicKey;
  };
  const noRelay = await plain(fundingCfg), noFunding = await plain(undefined);

  // ---- (b) RiskController markets (risk-e2e: 20x core ceiling, mark $100, oracle never pushed)
  const rcParams = { ...MARKET_PARAMS, tradeFeeBps: 10n, maxMoveBps: 20n, maxStaleness: 9000n, minMm: 1_000_000n };
  const dials = (d: Partial<Dials> = {}): Dials => ({
    lambdaBps: 10_000n, kinkBps: 5_000n, utilMaxBps: 200n, spreadBps: 20n, lLaunch: 200n, thr: [5_000_000_000n, 20_000_000_000n, 100_000_000_000n], lev: [500n, 1000n, 2000n],
    epochSlots: 12n, minAgeSlots: 0n, reportTtl: 216_000n, nFloorAtoms: 200_000_000n, venueMode: 0, attMaxTier: 1,
    riskAuth: riskAuth.publicKey, lpAuth: lpAuth.publicKey, riskKey: riskKey.publicKey, ...d,
  });
  const lpTok = await tokFor(lpFunder.publicKey, 100_000_000_000n);
  const mkRc = async (d: Partial<Dials>) => {
    const m = await newAcct(P, MARKET_SIZE), cfg = await newAcct(RCP, RC_CFG_SIZE), lp = await newAcct(P, PORTFOLIO_SIZE);
    const [rpda, rbump] = deriveRcPda(RCP, cfg.kp.publicKey);
    await send([m.ix, createMarket(P, { dex: DEX, market: m.kp.publicKey, mint: MINT, oracleAuth: oracleKey.publicKey, params: { ...rcParams, rewardRecipient: rewardKey.publicKey } })], [m.kp]);
    await send([cfg.ix, lp.ix, initRisk(RCP, { cfg: cfg.kp.publicKey, payer: funder.publicKey, percolator: P, dex: DEX, market: m.kp.publicKey, lpPortfolio: lp.kp.publicKey, rcPda: rpda, bump: rbump, dials: dials(d) })], [cfg.kp, lp.kp]);
    await send([depositCollateral(P, V, { portfolio: lp.kp.publicKey, depositor: lpFunder.publicKey, sourceToken: lpTok, amount: o.lpDeposit ?? 10_000_000_000n })], [lpFunder]);
    return { market: m.kp.publicKey, cfg: cfg.kp.publicKey, lp: lp.kp.publicKey };
  };
  const rc = await mkRc({});
  const youngAge = o.youngAgeSlots ?? 300n;
  const rcYoung = await mkRc({ minAgeSlots: youngAge });
  // a third RC market whose capacity is mostly used by P2P open interest (Core Op 11 bypasses the RC: the documented residual): 60 of N = 100 units
  const rcFull = await mkRc({});
  const fp = await mk();
  await send([coreTrade(P, { dex: DEX, market: rcFull.market, longPortfolio: fp.pa, longOwner: fp.a.publicKey, shortPortfolio: fp.pb, shortOwner: fp.b.publicKey, mode: TRADE_MODE.OPEN, qty: 60_000_000n })], [fp.a, fp.b]);
  return {
    manifest: { feedRelay: RP.toBase58(), risk: { program: RCP.toBase58(), cfgs: [rc.cfg.toBase58(), rcYoung.cfg.toBase58(), rcFull.cfg.toBase58()] } },
    rcFull: { ...rcFull, pair: fp },
    relay: { market: relayMarket, cfg: relayCfg, pda, source: src.publicKey, guardian, pair, fundingCfg, multBps },
    noRelay: { market: noRelay }, noFunding: { market: noFunding },
    rc: { ...rc, riskAuth }, rcYoung: { ...rcYoung, minAgeSlots: youngAge },
  };
}
