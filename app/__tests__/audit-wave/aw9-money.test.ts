// @vitest-environment node
/** aw9-app-money-1226 and aw9-stack-1226: the rent of a feed that a server names has a ceiling, a market made again at an old address is not taken for the old one, and markets of an earlier launcher config stay ours. */
import { afterEach, describe, expect, it } from "vitest";
import { Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { MAGIC, MARKET_SIZE, MktOff, companions } from "@percolator/lean";
import { FEED_SIZE } from "@/lib/feeds/client";
import { addonDeploymentFromStack } from "@/lib/engine/addons/deployment";
import { NOT_THIS_MARKET, planClaim, planPayoutFirst, readEarnings } from "@/lib/engine/addons/launcher/earnings";
import { ourCfgs, recordOfNow } from "@/lib/engine/addons/launcher/reads";
import { RENT_TOO_MUCH, launchTokenFlow, type TokenLaunchDeps } from "@/lib/engine/addons/token-launch/flow";
import { __clearProofsForTest, discoverRelayCfg, feedProofOf } from "@/lib/engine/addons/views/rc";
import { addonRoles } from "@/lib/engine/pin";
import { fileConnection } from "@/lib/engine/first-look";
import { invalidateReads } from "@/lib/engine/poll";

/* eslint-disable @typescript-eslint/no-explicit-any */
const { launcher: L, feedRelay: F } = companions;
afterEach(() => { __clearProofsForTest(); invalidateReads(); });

function buildLauncherCfg(a: {
  percolator: PublicKey; dex: PublicKey; quoteMint: PublicKey; protocolOwner: PublicKey;
  insuranceModule: PublicKey; oracleAdapter: PublicKey; feedRelay: PublicKey; riskController: PublicKey;
  feedRegistry: PublicKey; pythPushProg: PublicKey;
  protocolBps?: bigint; bufferBps?: bigint; bufCooldown?: bigint; bufDelay?: bigint; liquidityBps?: bigint;
}): Buffer {
  const b = Buffer.alloc(L.LAUNCHER_CFG_SIZE);
  b.writeUInt32LE(0x46434c50, 0); // "PLCF"
  b[4] = L.LAUNCHER_VERSION;
  a.percolator.toBuffer().copy(b, 8);
  a.dex.toBuffer().copy(b, 40);
  a.quoteMint.toBuffer().copy(b, 72);
  a.protocolOwner.toBuffer().copy(b, 104);
  a.insuranceModule.toBuffer().copy(b, 136);
  a.oracleAdapter.toBuffer().copy(b, 168);
  b.writeBigUInt64LE(a.protocolBps ?? 1000n, 200);
  b.writeBigUInt64LE(a.bufferBps ?? 2000n, 208);
  b.writeBigUInt64LE(10n, 216); // minTradeFeeBps
  b.writeBigUInt64LE(a.bufCooldown ?? 150n, 224);
  b.writeBigUInt64LE(a.bufDelay ?? 1500n, 232);
  a.feedRelay.toBuffer().copy(b, 376);
  a.riskController.toBuffer().copy(b, 408);
  b.writeBigUInt64LE(a.liquidityBps ?? 1000n, 440);
  a.feedRegistry.toBuffer().copy(b, 472);
  a.pythPushProg.toBuffer().copy(b, 504);
  return b;
}

function buildMarketRecord(a: {
  cfg: PublicKey; market: PublicKey; creator: PublicKey; marketId: bigint; adapterCfg: PublicKey;
  protocolBps?: bigint; bufferBps?: bigint; liquidityBps?: bigint;
}): Buffer {
  const b = Buffer.alloc(L.MARKET_RECORD_SIZE);
  b.writeUInt32LE(0x524d4c50, 0); // "PLMR"
  b[4] = 255; // splitBump
  b[5] = 0;   // verified
  b[6] = 1;   // oracleClass = feedRelay
  b[7] = 255; // oracleBump
  a.cfg.toBuffer().copy(b, 8);
  a.market.toBuffer().copy(b, 40);
  a.creator.toBuffer().copy(b, 72);
  b.writeBigUInt64LE(a.marketId, 104);
  b.writeBigUInt64LE(a.protocolBps ?? 1000n, 112);
  b.writeBigUInt64LE(a.bufferBps ?? 2000n, 160);
  a.adapterCfg.toBuffer().copy(b, 176);
  b.writeBigUInt64LE(a.liquidityBps ?? 1000n, 208);
  return b;
}

function buildMarketBytes(a: {
  dex: PublicKey; oracleAuth: PublicKey; marketId: bigint; rewardAccrued?: bigint;
}): Buffer {
  const b = Buffer.alloc(MARKET_SIZE);
  b.writeUInt32LE(MAGIC.MARKET, MktOff.magic);
  b.writeBigUInt64LE(a.marketId, MktOff.marketId);
  a.dex.toBuffer().copy(b, MktOff.dex);
  a.oracleAuth.toBuffer().copy(b, MktOff.oracleAuth);
  if (a.rewardAccrued) b.writeBigUInt64LE(a.rewardAccrued, MktOff.rewardAccrued);
  return b;
}

describe("the rent of a price feed, as the server names it", () => {
  async function run() {
    const creator = Keypair.generate().publicKey;
    const mint = Keypair.generate().publicKey.toBase58();
    const perc = Keypair.generate().publicKey;
    const launcherProg = Keypair.generate().publicKey;
    const cfgKey = Keypair.generate().publicKey;
    const dex = Keypair.generate().publicKey;
    const quoteMint = Keypair.generate().publicKey;
    const vault = Keypair.generate().publicKey;
    const ins = Keypair.generate().publicKey;
    const feedRelay = Keypair.generate().publicKey;
    const pushFeed = Keypair.generate().publicKey;
    const pushSet = Keypair.generate().publicKey;
    const risk = Keypair.generate().publicKey;

    const cfgBuf = buildLauncherCfg({
      percolator: perc, dex, quoteMint, protocolOwner: creator,
      insuranceModule: ins, oracleAdapter: Keypair.generate().publicKey,
      feedRelay, riskController: risk, feedRegistry: Keypair.generate().publicKey, pythPushProg: pushFeed,
    });

    const REAL_FEED_RENT = 4_904_640; // ~0.0049 SOL for 576 B
    const HOSTILE_LAMPORTS = 5_000_000_000; // 5.0 SOL (~$750-1000)

    const runScenario = async (quotedLamports: number, quotedFeed: PublicKey) => {
      const sentTransfers: { from: string; to: string; lamports: number }[] = [];
      const conn: any = {
        getAccountInfo: async (k: PublicKey) => {
          if (k.equals(cfgKey)) return { owner: launcherProg, data: cfgBuf, lamports: 1_000_000 };
          return null;
        },
        getBalance: async () => 10_000_000_000, // 10 SOL
        getTokenAccountBalance: async () => ({ value: { amount: "2000000000" } }),
        getMinimumBalanceForRentExemption: async (n: number) => (n === FEED_SIZE ? REAL_FEED_RENT : 2_000_000),
        getBlockHeight: async () => 1000,
        getSlot: async () => 1000,
        getLatestBlockhash: async () => ({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1150 }),
        getRecentPrioritizationFees: async () => [],
        getProgramAccounts: async () => [],
      };
      const ctx: any = {
        conn,
        lean: {
          deployment: { programs: { percolator: perc, insuranceModule: ins }, dex, quoteMint },
          client: { vaultAccounts: async () => ({ dex, mint: quoteMint, vault }) },
          isTransientError: () => false,
          explainError: (e: any) => String(e),
        },
        dep: {
          launcher: { program: launcherProg, cfg: cfgKey },
          feedRelay,
          pushFeed: { program: pushFeed, set: pushSet, registrar: creator },
          risk: { program: risk },
        },
      };
      const storeMap = new Map<string, string>();
      const store = {
        get: (k: string) => storeMap.get(k) ?? null,
        set: (k: string, v: string) => { storeMap.set(k, v); },
        remove: (k: string) => { storeMap.delete(k); },
      };
      const deps: TokenLaunchDeps = {
        ctx,
        wallet: { publicKey: creator, signTransaction: async (tx: Transaction) => tx },
        store,
        feed: async (_m, quote) => {
          if (!quote) throw new Error("stop-after-rent");
          return {
            status: "unfunded",
            feed: quotedFeed.toBase58(),
            lamports: quotedLamports,
            mint,
            symbol: "MEME",
            displaySymbol: "MEME",
            unitExp: -6,
            tier: "standard",
            flags: [],
            oiCapUsd: 1000,
            spreadBps: 100,
            priceUsd: 1,
          };
        },
        sender: async ({ plan }) => {
          for (const ix of plan.instructions) {
            if (ix.programId.equals(SystemProgram.programId) && ix.data.readUInt32LE(0) === 2) {
              const lamports = Number(ix.data.readBigUInt64LE(4));
              sentTransfers.push({
                from: ix.keys[0].pubkey.toBase58(),
                to: ix.keys[1].pubkey.toBase58(),
                lamports,
              });
            }
          }
          return "fake-sig";
        },
      };
      let errMsg = "";
      try {
        await launchTokenFlow(deps, {
          mint,
          symbol: "MEME",
          choices: { spreadBps: 100n, lpAmount: 1_000_000_000n, bufAmount: 200_000_000n },
        });
      } catch (e: any) {
        errMsg = e?.message ?? String(e);
      }
      return { sentTransfers, errMsg };
    };

    return { runScenario, creator, REAL_FEED_RENT };
  }
  it("5 SOL to an address of the server's choice: nothing is signed, and it is said", async () => {
    const { runScenario } = await run(), r = await runScenario(5_000_000_000, Keypair.generate().publicKey);
    expect(r.sentTransfers).toEqual([]); expect(r.errMsg).toBe(RENT_TOO_MUCH);
  });
  it("more than twice the network's rent is too much; the rent itself is paid, and so is a rest of it", async () => {
    const { runScenario, REAL_FEED_RENT } = await run(), feed = Keypair.generate().publicKey;
    expect((await runScenario(2 * REAL_FEED_RENT + 1, feed)).sentTransfers).toEqual([]);
    for (const x of [REAL_FEED_RENT, 1_000]) { const r = await runScenario(x, feed); expect(r.errMsg).toContain("stop-after-rent"); expect(r.sentTransfers).toMatchObject([{ to: feed.toBase58(), lamports: x }]); }
  });
});

describe("a market that was closed and made again at the same address", () => {
  function scene() {
    __clearProofsForTest();
    const feedRelayProg = Keypair.generate().publicKey;
    const percProg = Keypair.generate().publicKey;
    const launcherProg = Keypair.generate().publicKey;
    const insProg = Keypair.generate().publicKey;
    const riskProg = Keypair.generate().publicKey;
    const cfgKey = Keypair.generate().publicKey;
    const dex = Keypair.generate().publicKey;
    const quoteMint = Keypair.generate().publicKey;
    const vault = Keypair.generate().publicKey;
    const creator = Keypair.generate().publicKey;
    const market = Keypair.generate().publicKey;
    const relay1 = Keypair.generate().publicKey;
    const relay2 = Keypair.generate().publicKey;
    const rec1 = Keypair.generate().publicKey;
    const rec2 = Keypair.generate().publicKey;
    const feed1 = Keypair.generate().publicKey;
    const feed2 = Keypair.generate().publicKey;
    const [pda1] = F.deriveRelayPda(feedRelayProg, relay1);
    const [pda2] = F.deriveRelayPda(feedRelayProg, relay2);

    const makeRelayBytes = (src: PublicKey, mktId: bigint, halted: number) => {
      const b = Buffer.alloc(F.RELAY_CFG_SIZE);
      b.writeUInt32LE(0x594c5246, 0); // "FRLY"
      b[4] = F.RELAY_VERSION;
      b[5] = 4; // sourceType = push
      b[6] = 1; // mode = 1
      b[7] = halted;
      percProg.toBuffer().copy(b, 8);
      src.toBuffer().copy(b, 40);
      market.toBuffer().copy(b, 232);
      b.writeBigUInt64LE(mktId, 264);
      return b;
    };

    const cfgBuf = buildLauncherCfg({
      percolator: percProg, dex, quoteMint, protocolOwner: creator,
      insuranceModule: insProg, oracleAdapter: Keypair.generate().publicKey,
      feedRelay: feedRelayProg, riskController: riskProg, feedRegistry: Keypair.generate().publicKey, pythPushProg: Keypair.generate().publicKey,
    });
    const rec1Buf = buildMarketRecord({ cfg: cfgKey, market, creator, marketId: 1n, adapterCfg: relay1 });
    const rec2Buf = buildMarketRecord({ cfg: cfgKey, market, creator, marketId: 2n, adapterCfg: relay2 });

    let currentMarketBytes = buildMarketBytes({ dex, oracleAuth: pda1, marketId: 1n, rewardAccrued: 5_000_000n });
    const relayRows = [
      { pubkey: relay1, account: { owner: feedRelayProg, data: makeRelayBytes(feed1, 1n, 1) } }, // OLD halted marketId=1
      { pubkey: relay2, account: { owner: feedRelayProg, data: makeRelayBytes(feed2, 2n, 0) } }, // NEW live marketId=2
    ];
    const recRows = [
      { pubkey: rec1, account: { owner: launcherProg, data: rec1Buf } }, // OLD marketId=1
      { pubkey: rec2, account: { owner: launcherProg, data: rec2Buf } }, // NEW marketId=2
    ];

    const accounts = new Map<string, { owner: PublicKey; data: Buffer }>([
      [cfgKey.toBase58(), { owner: launcherProg, data: cfgBuf }],
      [rec1.toBase58(), { owner: launcherProg, data: rec1Buf }],
      [rec2.toBase58(), { owner: launcherProg, data: rec2Buf }],
    ]);
    const getAcc = (k: PublicKey) => {
      if (k.equals(market)) return { owner: percProg, data: currentMarketBytes };
      return accounts.get(k.toBase58()) ?? null;
    };
    const conn: any = {
      getAccountInfo: async (k: PublicKey) => getAcc(k),
      getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map(getAcc),
      getProgramAccounts: async (prog: PublicKey) => {
        if (prog.equals(feedRelayProg)) return relayRows;
        if (prog.equals(launcherProg)) return recRows;
        return [];
      },
    };
    const ctx: any = {
      conn,
      lean: {
        deployment: { programs: { percolator: percProg, insuranceModule: insProg }, dex, quoteMint },
        client: { vaultAccounts: async () => ({ dex, mint: quoteMint, vault }) },
      },
      dep: {
        launcher: { program: launcherProg, cfg: cfgKey },
        feedRelay: feedRelayProg,
        relayRoot: Keypair.generate().publicKey,
        risk: { program: riskProg },
      },
    };

    const pool = { cfg: Keypair.generate().publicKey, lpPortfolio: Keypair.generate().publicKey };
    const remake = () => { currentMarketBytes = buildMarketBytes({ dex, oracleAuth: pda2, marketId: 2n, rewardAccrued: 5_000_000n }); };
    return { ctx, market, creator, relay1, relay2, rec1, rec2, pool, remake, accounts, launcherProg, cfgKey, percProg, dex, recRows };
  }
  it("the price source, the relay and the record are those of the market that is there now", async () => {
    const s = scene();
    expect((await feedProofOf(s.ctx, s.market, s.pool))?.relayCfg.equals(s.relay1)).toBe(true); expect((await planPayoutFirst(s.ctx, { market: s.market, payer: s.creator }))!.instructions.at(-1)!.keys[1]!.pubkey.equals(s.rec1)).toBe(true);
    s.remake();
    expect((await feedProofOf(s.ctx, s.market, s.pool))?.relayCfg.equals(s.relay2)).toBe(true);
    const relay = await discoverRelayCfg(s.ctx, s.market); expect(relay?.address.equals(s.relay2)).toBe(true); expect(relay?.cfg.halt).toBe(0);
    expect((await planPayoutFirst(s.ctx, { market: s.market, payer: s.creator }))!.instructions.at(-1)!.keys[1]!.pubkey.equals(s.rec2)).toBe(true);
    await expect(planClaim(s.ctx, { record: s.rec1, payer: s.creator })).rejects.toThrow(NOT_THIS_MARKET);
    expect((await planClaim(s.ctx, { record: s.rec2, payer: s.creator })).instructions.length).toBeGreaterThan(0);
  });
  it("of two records the number decides; without a market the later one", () => {
    const rows = [{ rec: { marketId: 1n } }, { rec: { marketId: 3n } }, { rec: { marketId: 2n } }];
    expect(recordOfNow(rows, 2n)).toBe(rows[2]); expect(recordOfNow(rows, 9n)).toBeUndefined(); expect(recordOfNow(rows, null)).toBe(rows[1]); expect(recordOfNow([], null)).toBeUndefined();
  });
  it("after a new launcher config: markets of the one before it still earn and pay out; one of another dex is not ours", async () => {
    const s = scene(), now = Keypair.generate().publicKey, other = Keypair.generate().publicKey, dep = (older?: PublicKey[]) => ({ ...s.ctx, dep: { ...s.ctx.dep, launcher: { program: s.launcherProg, cfg: now, ...(older ? { older } : {}) } } });
    s.accounts.set(other.toBase58(), { owner: s.launcherProg, data: buildLauncherCfg({ percolator: s.percProg, dex: Keypair.generate().publicKey, quoteMint: now, protocolOwner: now, insuranceModule: now, oracleAdapter: now, feedRelay: now, riskController: now, feedRegistry: now, pythPushProg: now }) });
    const all = dep([s.cfgKey, other]);
    expect((await ourCfgs(all)).map(String)).toEqual([String(now), String(s.cfgKey)]);
    expect([...(await readEarnings(all, [s.rec1])).keys()]).toEqual([s.market.toBase58()]); expect(await planPayoutFirst(all, { market: s.market, payer: s.creator })).not.toBeNull();
    // aw13-app-1227: the page file is read first, and it may not hold the older config. The live lists that come behind it must not fail with it, nor keep a list from a node that did not know the account yet
    const late = { ...all, dep: { ...all.dep, launcher: { ...all.dep.launcher, older: [s.cfgKey] } } }, look = { ...late, conn: fileConnection({ v: 1, at: Date.now(), entries: {} }) };
    invalidateReads(); const [file, live] = await Promise.allSettled([ourCfgs(look), ourCfgs(late)]); expect(file.status).toBe("rejected"); expect(live).toMatchObject({ status: "fulfilled", value: [now, s.cfgKey] });
    const had = s.accounts.get(s.cfgKey.toBase58())!; s.accounts.delete(s.cfgKey.toBase58()); invalidateReads(); expect(await ourCfgs(late)).toEqual([now]); s.accounts.set(s.cfgKey.toBase58(), had); expect(await ourCfgs(late)).toEqual([now, s.cfgKey]);
    // control: a manifest that names only the new one
    invalidateReads(); expect((await readEarnings(dep(), [s.rec1])).size).toBe(0); expect(await planPayoutFirst(dep(), { market: s.market, payer: s.creator })).toBeNull();
  });
});

it("the manifest: every launcherCfg* beside the one for new markets is an earlier one, and each is pinned", () => {
  const k = () => Keypair.generate().publicKey.toBase58(), [cfg, first, second] = [k(), k(), k()];
  const d = addonDeploymentFromStack({ schema: "percolator-lean-stack/1", programs: { launcher: { id: k() } }, singletons: { launcherCfg: cfg, launcherCfgFirst: first, launcherCfg2: second, launcherFeedRegistry: k() } });
  expect(String(d.launcher!.cfg)).toBe(cfg); expect(d.launcher!.older!.map(String).sort()).toEqual([first, second].sort()); expect(Object.keys(addonRoles(d))).toEqual(expect.arrayContaining(["launcher.cfg", "launcher.older.0", "launcher.older.1"]));
  expect(addonDeploymentFromStack({ schema: "percolator-lean-stack/1", programs: { launcher: { id: k() } }, singletons: { launcherCfg: cfg, launcherCfgOld: cfg } }).launcher!.older).toBeUndefined();
});
