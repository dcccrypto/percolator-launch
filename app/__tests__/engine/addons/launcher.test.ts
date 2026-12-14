// @vitest-environment node
/** Launcher add-on unit tests (no validator): plan shape, transaction size, client-side validation, fee split. */
import { describe, it, expect } from "vitest";
import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { MARKET_SIZE } from "@percolator/lean";
import { buildLaunchPlans, newLaunchSession, validateLaunch, feeSplit, DEFAULT_LAUNCH, type LaunchEnv, type LaunchInputs } from "@/lib/engine/addons/launcher/plans";
import { memoryLaunchStore, saveLaunch, loadLaunches, clearLaunch, reconcileLaunch } from "@/lib/engine/addons/launcher/store";
import { RELAY_CFG_SIZE } from "@/lib/engine/addons/vendor/feedrelay";
import { LAUNCHER_CFG_SIZE, MARKET_RECORD_SIZE } from "@/lib/engine/addons/vendor/launcher";

const k = () => Keypair.generate().publicKey;
const creator = k();
const inputs: LaunchInputs = { feed: { label: "BTC price feed", symbol: "BTC", feed: k(), feedType: 1, owner: k(), feedId: Buffer.alloc(32, 7), adapterCfg: k() }, initPrice: 100_000_000n, ...DEFAULT_LAUNCH };
const relayProg = k();
const cfg = { protocolBps: 2000n, bufferBps: 1200n, lpBps: 3200n, minTradeFeeBps: 5n, bufCooldown: 0n, bufDelay: 300n, protocolOwner: k() } as LaunchEnv["cfg"];
const env: LaunchEnv = { launcher: k(), cfgKey: k(), cfg, percolator: k(), dex: k(), quoteMint: k(), oracleAdapter: k(), insuranceModule: k(), feedRelay: relayProg, rent: { record: 1, market: 2, adapter: 3, relay: 4 } };

describe("launcher plans", () => {
  it("builds 3 plans; each fits one transaction (1232 B) with the wallet + fresh-account signers", () => {
    const s = newLaunchSession(inputs, creator);
    const plans = buildLaunchPlans(s, env);
    expect(plans).toHaveLength(3);
    expect(plans.map((p) => p.signers.length)).toEqual([2, 1, 0]);
    for (const p of plans) {
      const tx = new Transaction({ feePayer: creator, recentBlockhash: PublicKey.default.toBase58() }).add(...p.instructions);
      const size = tx.serialize({ requireAllSignatures: false, verifySignatures: false }).length + 64 * (p.signers.length + 1);
      expect(size, p.label).toBeLessThanOrEqual(1232 - 100); // headroom for the compute-budget instructions sendTx prepends
    }
  });
  it("creates the record and the market with the sizes the programs expect, owned by the launcher and Core", () => {
    const s = newLaunchSession(inputs, creator);
    const [launch] = buildLaunchPlans(s, env);
    const ci = launch.instructions.slice(0, 2).map((i) => ({ space: Number(i.data.readBigUInt64LE(12)), owner: new PublicKey(i.data.subarray(20, 52)) }));
    expect(ci[0]).toEqual({ space: MARKET_RECORD_SIZE, owner: env.launcher });
    expect(ci[1]).toEqual({ space: MARKET_SIZE, owner: env.percolator });
    expect(LAUNCHER_CFG_SIZE).toBe(480);
  });
  it("a second session never reuses accounts", () => {
    const a = newLaunchSession(inputs, creator), b = newLaunchSession(inputs, creator);
    expect(a.market.publicKey.equals(b.market.publicKey)).toBe(false);
  });
});

describe("validateLaunch / feeSplit", () => {
  it("defaults pass; floor, zero, over-100% and mm >= im are flagged", () => {
    expect(validateLaunch(inputs, cfg)).toEqual([]);
    expect(validateLaunch({ ...inputs, tradeFeeBps: 4n }, cfg)[0]).toMatch(/at least 0.05%/);
    expect(validateLaunch({ ...inputs, initPrice: 0n }, cfg)[0]).toMatch(/Starting price/);
    expect(validateLaunch({ ...inputs, liqFeeBps: 10_001n }, cfg)[0]).toMatch(/100%/);
    expect(validateLaunch({ ...inputs, mmBps: 1000n }, cfg)[0]).toMatch(/below initial/);
    expect(validateLaunch({}, cfg)).toContain("Pick a price feed");
  });
  it("fee split: protocol 20% / stakers 12% / Earn vault 32% / creator 36%", () => {
    expect(feeSplit(cfg)).toEqual({ protocolBps: 2000n, bufferBps: 1200n, lpBps: 3200n, creatorBps: 3600n });
  });
});

describe("class 1 (FeedRelay) plans", () => {
  it("fit one transaction each; the relay cfg is created in step 2 (RELAY_CFG_SIZE, relay program) and signs it", () => {
    const s = newLaunchSession({ ...inputs, oracleClass: 1 }, creator);
    const plans = buildLaunchPlans(s, env);
    expect(plans.map((p) => p.signers.length)).toEqual([2, 1, 0]);
    for (const p of plans) {
      const tx = new Transaction({ feePayer: creator, recentBlockhash: PublicKey.default.toBase58() }).add(...p.instructions);
      expect(tx.serialize({ requireAllSignatures: false, verifySignatures: false }).length + 64 * (p.signers.length + 1), p.label).toBeLessThanOrEqual(1232 - 100);
    }
    const create = plans[1].instructions[0];
    expect(Number(create.data.readBigUInt64LE(12))).toBe(RELAY_CFG_SIZE);
    expect(new PublicKey(create.data.subarray(20, 52)).equals(relayProg)).toBe(true);
  });
  it("InitRelay minFundDt = 10 (spec default) and never above maxStaleness / 2", () => {
    const initOf = (maxStaleness: bigint) => buildLaunchPlans(newLaunchSession({ ...inputs, oracleClass: 1, maxStaleness }, creator), env)[1].instructions[1].data.readBigUInt64LE(80);
    expect(initOf(9000n)).toBe(10n);
    expect(initOf(6n)).toBe(3n);
  });
  it("refuses to build without a FeedRelay program in the deployment", () => {
    expect(() => buildLaunchPlans(newLaunchSession({ ...inputs, oracleClass: 1 }, creator), { ...env, feedRelay: undefined })).toThrow(/no FeedRelay/);
  });
});

describe("launch session persistence", () => {
  const cfgKey = k();
  it("round-trips inputs and step flags; keeps only the secrets a pending step still needs; resumes with the same accounts", () => {
    const store = memoryLaunchStore(), s = newLaunchSession(inputs, creator);
    saveLaunch(store, cfgKey, s);
    let [a] = loadLaunches(store, cfgKey, creator);
    expect(a.done).toEqual([false, false, false]);
    expect(a.record.publicKey.equals(s.record.publicKey) && a.market.publicKey.equals(s.market.publicKey) && a.adapter.publicKey.equals(s.adapter.publicKey)).toBe(true);
    expect(Buffer.from(a.adapter.secretKey).equals(Buffer.from(s.adapter.secretKey))).toBe(true);
    expect(a.inputs).toMatchObject({ initPrice: inputs.initPrice, tradeFeeBps: inputs.tradeFeeBps, maxOi: inputs.maxOi });
    expect(a.inputs.feed.feedId.equals(inputs.feed.feedId) && a.inputs.feed.feed.equals(inputs.feed.feed)).toBe(true);
    // step 1 lands: record / market secrets are dropped from the store
    s.done[0] = true; saveLaunch(store, cfgKey, s);
    [a] = loadLaunches(store, cfgKey, creator);
    expect(a.done).toEqual([true, false, false]);
    expect(() => a.record.secretKey).toThrow(/not stored/);
    expect(Buffer.from(a.adapter.secretKey).equals(Buffer.from(s.adapter.secretKey))).toBe(true); // still needed for step 2
    // the rebuilt session plans step 2 with the same accounts and needs only the oracle cfg key
    const plans = buildLaunchPlans(a, env);
    expect(plans[1].signers[0].publicKey.equals(s.adapter.publicKey)).toBe(true);
    // step 2 lands: no secrets at all
    s.done[1] = true; saveLaunch(store, cfgKey, s);
    [a] = loadLaunches(store, cfgKey, creator);
    expect(() => a.adapter.secretKey).toThrow(/not stored/);
    // other wallets / cfgs see nothing; completion clears
    expect(loadLaunches(store, cfgKey, k())).toHaveLength(0);
    expect(loadLaunches(store, k(), creator)).toHaveLength(0);
    clearLaunch(store, cfgKey, s);
    expect(loadLaunches(store, cfgKey, creator)).toHaveLength(0);
  });
  it("the stored text never contains the secret of a landed step", () => {
    const mem = new Map<string, string>(), store = { get: (x: string) => mem.get(x) ?? null, set: (x: string, v: string) => void mem.set(x, v), remove: (x: string) => void mem.delete(x) };
    const s = newLaunchSession(inputs, creator); s.done[0] = true; saveLaunch(store, cfgKey, s);
    const text = [...mem.values()].join("\n");
    expect(text).not.toContain(Buffer.from(s.record.secretKey).toString("base64"));
    expect(text).not.toContain(Buffer.from(s.market.secretKey).toString("base64"));
    expect(text).toContain(Buffer.from(s.adapter.secretKey).toString("base64"));
  });
  it("reconcile: the chain decides which steps landed", async () => {
    const s = newLaunchSession(inputs, creator);
    const rec = { data: Buffer.alloc(264) };
    const conn = (a: unknown, b: unknown) => ({ getMultipleAccountsInfo: async () => [a, b] }) as never;
    await reconcileLaunch(conn(null, null), s); expect(s.done).toEqual([false, false, false]);
    await reconcileLaunch(conn(rec, null), s); expect(s.done).toEqual([true, false, false]);
    await reconcileLaunch(conn(rec, { data: Buffer.alloc(312) }), s); expect(s.done).toEqual([true, true, false]);
    const v = { data: Buffer.alloc(264) }; v.data[5] = 1;
    await reconcileLaunch(conn(v, { data: Buffer.alloc(312) }), s); expect(s.done).toEqual([true, true, true]);
  });
});
