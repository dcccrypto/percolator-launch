// @vitest-environment node
/** Launcher add-on unit tests (no validator): plan shape, transaction size, client-side validation, fee split. */
import { describe, it, expect } from "vitest";
import { Keypair, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { MARKET_SIZE, companions } from "@percolator/lean";
import { buildLaunchPlans, newLaunchSession, validateLaunch, feeSplit, gateRefusal, feedIndexes, DEFAULT_LAUNCH, LAUNCH_STEPS, type LaunchEnv, type LaunchInputs, type GateEnv } from "@/lib/engine/addons/launcher/plans";
import { launchEnv } from "@/lib/engine/addons/launcher/plans";
import { memoryLaunchStore, saveLaunch, loadLaunches, clearLaunch, reconcileLaunch } from "@/lib/engine/addons/launcher/store";

const { launcher: L, feedRelay: F, betaGate: G } = companions;
const RELAY_CFG_SIZE = F.RELAY_CFG_SIZE, MARKET_RECORD_SIZE = L.MARKET_RECORD_SIZE;

const k = () => Keypair.generate().publicKey;
const creator = k();
const feedKey = k();
const inputs: LaunchInputs = { feed: { label: "BTC price feed", symbol: "BTC", feed: feedKey, feedType: 1, feedId: Buffer.alloc(32, 7), shard: 0 }, feedPrice: 100_000_000n, ...DEFAULT_LAUNCH };
/** a FeedRegistry / relay root account with `feedKey` as entry 1 (entry 0 is another feed): the layouts the clients parse */
const registryData = (() => { const b = Buffer.alloc(L.FEED_REGISTRY_SIZE); b.writeUInt32LE(0x52464c50, 0); b.writeBigUInt64LE(2n, 8); k().toBuffer().copy(b, 64); feedKey.toBuffer().copy(b, 64 + 176); return b; })();
const rootData = (() => { const b = Buffer.alloc(F.ROOT_SIZE); b.writeUInt32LE(0x54525246, 0); b.writeBigUInt64LE(2n, 8); k().toBuffer().copy(b, 192); feedKey.toBuffer().copy(b, 192 + 176); return b; })();
const relayProg = k();
const cfg = { protocolBps: 2000n, bufferBps: 1200n, minTradeFeeBps: 5n, bufCooldown: 0n, bufDelay: 300n, protocolOwner: k() } as LaunchEnv["cfg"];
const env: LaunchEnv = { launcher: k(), cfgKey: k(), cfg, percolator: k(), dex: k(), quoteMint: k(), insuranceModule: k(), feedRelay: relayProg, registry: k(), registryData, relayRoot: k(), relayRootData: rootData, gate: null, rent: { record: 1, market: 2, relay: 4 } };

const size = (p: { instructions: import("@solana/web3.js").TransactionInstruction[]; signers: unknown[] }) =>
  new Transaction({ feePayer: creator, recentBlockhash: PublicKey.default.toBase58() }).add(...p.instructions).serialize({ requireAllSignatures: false, verifySignatures: false }).length + 64 * (p.signers.length + 1);

describe("launch plans (the price feed is always the relay, FeedRelay v3)", () => {
  it("builds 2 plans: create+launch, then ONE atomic transaction with InitRelay + pool + crank + activate; each fits 1232 B", () => {
    const s = newLaunchSession(inputs, creator), plans = buildLaunchPlans(s, env);
    expect(LAUNCH_STEPS).toBe(2);
    expect(plans).toHaveLength(2);
    expect(plans.map((p) => p.signers.length)).toEqual([2, 1]);
    for (const p of plans) expect(size(p), p.label).toBeLessThanOrEqual(1232 - 100); // headroom for the compute-budget instructions sendTx prepends
    expect(plans[1].instructions).toHaveLength(5);
    const [create, init, , crank, act] = plans[1].instructions;
    expect(Number(create.data.readBigUInt64LE(12))).toBe(RELAY_CFG_SIZE);
    expect(RELAY_CFG_SIZE).toBe(352);
    expect(new PublicKey(create.data.subarray(20, 52)).equals(relayProg)).toBe(true);
    expect(init.programId.equals(relayProg)).toBe(true);
    expect(init.keys).toHaveLength(6);
    expect(init.keys[5].pubkey.equals(env.relayRoot)).toBe(true);
    expect(init.data[88]).toBe(1); // rootIdx: the feed is entry 1 of the relay root
    expect(crank.programId.equals(relayProg)).toBe(true); // the crank runs before Activate in the same tx (else 1130 markOffFeed)
    expect(crank.keys).toHaveLength(6);
    expect(crank.keys[5].pubkey.equals(env.relayRoot)).toBe(true);
    expect(act.programId.equals(env.launcher)).toBe(true);
    expect(act.data).toEqual(Buffer.from([3, 1, 0])); // legs: registry index of the feed = 1
    expect(act.keys).toHaveLength(7); // cfg, record, market, oracle cfg, buf pool, registry, 1 leg
    const launch = plans[0].instructions[2];
    expect(launch.data[3]).toBe(L.ORACLE_CLASS.feedRelay);
    expect(launch.data.subarray(144, 176).equals(s.adapter.publicKey.toBuffer())).toBe(true); // pinned at birth
    expect(launch.keys[7].pubkey.equals(F.deriveRelayPda(relayProg, s.adapter.publicKey)[0])).toBe(true); // the market's oracle authority
  });
  it("creates the record (272 B) and the market with the sizes the programs expect, owned by the launcher and Core", () => {
    const [launch] = buildLaunchPlans(newLaunchSession(inputs, creator), env);
    const ci = launch.instructions.slice(0, 2).map((i) => ({ space: Number(i.data.readBigUInt64LE(12)), owner: new PublicKey(i.data.subarray(20, 52)) }));
    expect(ci[0]).toEqual({ space: MARKET_RECORD_SIZE, owner: env.launcher });
    expect(MARKET_RECORD_SIZE).toBe(272);
    expect(ci[1]).toEqual({ space: MARKET_SIZE, owner: env.percolator });
    expect(launch.instructions[2].keys).toHaveLength(9); // no gate: no gate accounts
  });
  it("a feed the launcher registry does not know is refused before any wallet prompt", () => {
    expect(() => buildLaunchPlans(newLaunchSession({ ...inputs, feed: { ...inputs.feed, feed: k() } }, creator), env)).toThrow(/not registered with the launcher/);
  });
  it("a second session never reuses accounts", () => {
    const a = newLaunchSession(inputs, creator), b = newLaunchSession(inputs, creator);
    expect(a.market.publicKey.equals(b.market.publicKey)).toBe(false);
  });
});

describe("BetaGate", () => {
  const gcfg = { version: 1, open: 0, authority: k(), launcher: k(), percolator: k(), permitsGranted: 1n,
    caps: { maxOiCap: 50_000_000_000n, minImBps: 500n, maxMoveBpsCap: 100n, maxStalenessCap: 1500n, maxMarketsPerCreator: 2n, maxTradeFeeBps: 100n } };
  const permit = { bump: 1, revoked: 0, cfg: k(), creator, marketsLaunched: 0n, grantSlot: 1n, lastLaunchSlot: 0n };
  const gate = (o: Partial<GateEnv> = {}): GateEnv => ({ prog: k(), cfg: k(), permit: k(), gateCfg: gcfg, permitData: permit, ...o });
  it("no gate: nothing to check; a gate without a permit, with a revoked one, or over its caps says why", () => {
    expect(gateRefusal(null)).toBeNull();
    expect(gateRefusal(gate())).toBeNull();
    expect(gateRefusal(gate({ permitData: null }))).toMatch(/no permit/);
    expect(gateRefusal(gate({ permitData: { ...permit, revoked: 1 } }))).toMatch(/revoked/);
    expect(gateRefusal(gate({ permitData: { ...permit, marketsLaunched: 2n } }))).toMatch(/per creator/);
    expect(gateRefusal(gate({ prog: null }))).toMatch(/does not name the BetaGate program/);
    expect(gateRefusal(gate(), { maxOi: 60_000_000_000n })).toMatch(/open interest/);
    expect(gateRefusal(gate(), { imBps: 400n })).toMatch(/initial margin/);
    expect(validateLaunch(inputs, cfg, gate({ permitData: null }))[0]).toMatch(/no permit/);
  });
  it("with a gate pinned, LaunchMarket carries the 3 gate accounts (gate program, gate cfg, permit W); without a permit nothing is built", () => {
    const g = gate();
    const [launch] = buildLaunchPlans(newLaunchSession(inputs, creator), { ...env, gate: g });
    const keys = launch.instructions[2].keys;
    expect(keys).toHaveLength(12);
    expect(keys[9].pubkey.equals(g.prog!)).toBe(true);
    expect(keys[10].pubkey.equals(g.cfg)).toBe(true);
    expect(keys[11].pubkey.equals(g.permit!) && keys[11].isWritable).toBe(true);
    expect(() => buildLaunchPlans(newLaunchSession(inputs, creator), { ...env, gate: gate({ permitData: null }) })).toThrow(/no permit/);
    expect(G.derivePermit(k(), k(), creator)[0]).toBeInstanceOf(PublicKey); // the client's PDA the hook reads the permit from
  });
});

describe("validateLaunch / feeSplit", () => {
  it("defaults pass; floor, zero, over-100% and mm >= im are flagged", () => {
    expect(validateLaunch(inputs, cfg)).toEqual([]);
    expect(validateLaunch({ ...inputs, tradeFeeBps: 4n }, cfg)[0]).toMatch(/at least 0.05%/);
    expect(validateLaunch({ ...inputs, feedPrice: 0n }, cfg)[0]).toMatch(/Waiting for the price/);
    expect(validateLaunch({ ...inputs, liqFeeBps: 10_001n }, cfg)[0]).toMatch(/100%/);
    expect(validateLaunch({ ...inputs, mmBps: 1000n }, cfg)[0]).toMatch(/below initial/);
    expect(validateLaunch({}, cfg)).toContain("Pick a price feed");
  });
  it("fee split: protocol 20% / stakers 12% / creator takes the remainder 68%", () => {
    expect(feeSplit(cfg)).toEqual({ protocolBps: 2000n, bufferBps: 1200n, creatorBps: 6800n });
  });
});

describe("relay terms and refusals before a prompt", () => {
  it("canonical InitRelay terms (source age <= 60 s, confidence 50 bps, no EWMA) and minFundDt = 10 never above maxStaleness / 2", () => {
    const initOf = (maxStaleness: bigint) => buildLaunchPlans(newLaunchSession({ ...inputs, maxStaleness }, creator), env)[1].instructions[1].data;
    expect(initOf(600n).readBigUInt64LE(80)).toBe(10n);
    expect(initOf(600n).readBigUInt64LE(8)).toBe(60n);
    expect(initOf(600n).readBigUInt64LE(16)).toBe(50n);
    expect(initOf(600n).readBigUInt64LE(56)).toBe(0n);
    expect(initOf(6n).readBigUInt64LE(80)).toBe(3n);
  });
  it("refuses to build without the relay root, or for a feed not in the root", () => {
    expect(() => buildLaunchPlans(newLaunchSession(inputs, creator), { ...env, relayRootData: undefined })).toThrow(/root is not available/);
    const noEntry = Buffer.from(rootData); noEntry.writeBigUInt64LE(1n, 8);
    expect(() => feedIndexes({ registryData, relayRootData: noEntry }, feedKey)).toThrow(/not registered with the FeedRelay root/);
  });
  it("refuses a deployment without a FeedRelay program", async () => {
    const lcfg = Buffer.alloc(L.LAUNCHER_CFG_SIZE); lcfg.writeUInt32LE(0x46434c50, 0); k().toBuffer().copy(lcfg, 472);
    const program = k(), ctx = { dep: { launcher: { cfg: k(), program } }, conn: { getAccountInfo: async () => ({ owner: program, data: lcfg }) }, lean: { deployment: { programs: {} } } } as never;
    await expect(launchEnv(ctx)).rejects.toThrow(/no FeedRelay/);
  });
  it("a user token's own feed is refused (form and plan): no keeper would serve it", () => {
    const own: LaunchInputs = { ...inputs, feed: { ...inputs.feed, kind: "pushfeed" } };
    expect(validateLaunch(own, cfg).join()).toMatch(/Other tokens are not open yet/);
    expect(() => buildLaunchPlans(newLaunchSession(own, creator), env)).toThrow(/not available yet/);
  });
});

describe("launch session persistence", () => {
  const cfgKey = k();
  it("round-trips inputs and step flags; keeps only the secrets a pending step still needs; resumes with the same accounts", () => {
    const store = memoryLaunchStore(), s = newLaunchSession(inputs, creator);
    saveLaunch(store, cfgKey, s);
    let [a] = loadLaunches(store, cfgKey, creator);
    expect(a.done).toEqual([false, false]);
    expect(a.record.publicKey.equals(s.record.publicKey) && a.market.publicKey.equals(s.market.publicKey) && a.adapter.publicKey.equals(s.adapter.publicKey)).toBe(true);
    expect(Buffer.from(a.adapter.secretKey).equals(Buffer.from(s.adapter.secretKey))).toBe(true);
    expect(a.inputs).toMatchObject({ feedPrice: inputs.feedPrice, tradeFeeBps: inputs.tradeFeeBps, maxOi: inputs.maxOi });
    expect(a.inputs.feed.feedId.equals(inputs.feed.feedId) && a.inputs.feed.feed.equals(inputs.feed.feed)).toBe(true);
    // step 1 lands: record / market secrets are dropped from the store
    s.done[0] = true; saveLaunch(store, cfgKey, s);
    [a] = loadLaunches(store, cfgKey, creator);
    expect(a.done).toEqual([true, false]);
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
  it("reconcile: the chain decides which steps landed (step 2 = the record is verified)", async () => {
    const s = newLaunchSession(inputs, creator);
    const launcher = Keypair.generate().publicKey;
    const record = (verified: number) => { const d = Buffer.alloc(L.MARKET_RECORD_SIZE); d.writeUInt32LE(0x524d4c50, 0); d[5] = verified; s.market.publicKey.toBuffer().copy(d, 40); creator.toBuffer().copy(d, 72); return { owner: launcher, data: d }; };
    const conn = (a: unknown) => ({ getAccountInfo: async () => a }) as never;
    await reconcileLaunch(conn(null), s, launcher); expect(s.done).toEqual([false, false]);
    await reconcileLaunch(conn(record(0)), s, launcher); expect(s.done).toEqual([true, false]);
    await reconcileLaunch(conn(record(2)), s, launcher); expect(s.done).toEqual([true, true]);
  });
  it("reconcile ignores an account at the record address that is not a launcher record for this market and creator (a dust transfer must not read as step 1)", async () => {
    const launcher = Keypair.generate().publicKey, conn = (a: unknown) => ({ getAccountInfo: async () => a }) as never;
    const fresh = () => newLaunchSession(inputs, creator);
    let s = fresh(); await reconcileLaunch(conn({ owner: SystemProgram.programId, data: Buffer.alloc(0) }), s, launcher); expect(s.done).toEqual([false, false]);
    s = fresh(); await reconcileLaunch(conn({ owner: Keypair.generate().publicKey, data: Buffer.alloc(L.MARKET_RECORD_SIZE) }), s, launcher); expect(s.done).toEqual([false, false]);
    const other = Buffer.alloc(L.MARKET_RECORD_SIZE); other.writeUInt32LE(0x524d4c50, 0); // a real record, but of another market
    s = fresh(); await reconcileLaunch(conn({ owner: launcher, data: other }), s, launcher); expect(s.done).toEqual([false, false]);
    s = fresh(); await reconcileLaunch(conn({ owner: launcher, data: Buffer.alloc(10) }), s, launcher); expect(s.done).toEqual([false, false]);
  });
  it("a stored entry from the programs before this stack (v1, v2) is dropped, not resumed", () => {
    const store = memoryLaunchStore(), s = newLaunchSession(inputs, creator);
    saveLaunch(store, cfgKey, s);
    const key = `percolator:lean:launch:${cfgKey.toBase58()}:${creator.toBase58()}:${s.record.publicKey.toBase58()}`, raw = JSON.parse(store.get(key)!);
    expect(loadLaunches(store, cfgKey, creator)).toHaveLength(1);
    for (const v of [1, 2]) {
      store.set(key, JSON.stringify({ ...raw, v }));
      expect(loadLaunches(store, cfgKey, creator)).toHaveLength(0);
    }
  });
});

describe("canonical terms (CANON_MARK)", () => {
  it("flags a price max age outside 300-1500 slots and a max move outside 2-100 bps, and a feed price with no headroom", () => {
    expect(validateLaunch({ ...inputs, maxStaleness: 9000n }, cfg)[0]).toMatch(/300-1500 slots/);
    expect(validateLaunch({ ...inputs, maxStaleness: 100n }, cfg)[0]).toMatch(/300-1500 slots/);
    expect(validateLaunch({ ...inputs, maxMoveBps: 101n }, cfg)[0]).toMatch(/Max price move must be/);
    expect(validateLaunch({ ...inputs, maxMoveBps: 1n }, cfg)[0]).toMatch(/Max price move must be/);
    expect(validateLaunch({ ...inputs, feedPrice: 100n }, cfg).join()).toMatch(/too small/);
  });
});
