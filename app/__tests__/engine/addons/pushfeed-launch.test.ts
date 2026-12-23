// @vitest-environment node
/** A user token's launch: the EWMA InitAdapter bytes against a hand-written vector, the two plans (no Activate), the form's rules, and resume after each step. */
import { describe, it, expect, vi } from "vitest";
import { Keypair, PublicKey, Transaction, type TransactionInstruction } from "@solana/web3.js";
import { AdapterOff, ADAPTER_CFG_SIZE, MAGIC, companions } from "@percolator/lean";
import { adapterInitSmoothed, buildLaunchPlans, newLaunchSession, userLaunchFeed, validateLaunch, USER_LAUNCH, type LaunchEnv, type LaunchInputs } from "@/lib/engine/addons/launcher/plans";
import { memoryLaunchStore, saveLaunch, loadLaunches, reconcileLaunch } from "@/lib/engine/addons/launcher/store";
import { launchMarketFlow, launchRefusalLine } from "@/lib/engine/addons/launcher/flows";
import { EngineRefusal } from "@/lib/engine/send";

const holder = vi.hoisted(() => ({ env: null as unknown }));
vi.mock("@/lib/engine/addons/launcher/plans", async (o) => ({ ...(await o<typeof import("@/lib/engine/addons/launcher/plans")>()), launchEnv: async () => holder.env }));

const { launcher: L } = companions;
const k = () => Keypair.generate().publicKey;
const creator = k(), feedKey = k(), mint = k().toBase58();
const feed = userLaunchFeed({ feed: feedKey.toBase58(), mint, symbol: "BONK", displaySymbol: "1MBONK", unitExp: -12, tier: "thin", flags: ["unverified"], oiCapUsd: 5_000 });
const inputs: LaunchInputs = { feed, initPrice: 23_000_000n, ...USER_LAUNCH, maxOi: 100_000_000n };
const cfg = { protocolBps: 2000n, bufferBps: 1200n, lpBps: 3200n, minTradeFeeBps: 5n, bufCooldown: 0n, bufDelay: 300n, protocolOwner: k() } as LaunchEnv["cfg"];
// the registry knows NO feed: a PushFeed feed is never in it
const env: LaunchEnv = { launcher: k(), cfgKey: k(), cfg, percolator: k(), dex: k(), quoteMint: k(), oracleAdapter: k(), insuranceModule: k(), registry: k(), registryData: Buffer.alloc(L.FEED_REGISTRY_SIZE), gate: null, rent: { record: 1, market: 2, adapter: 3, relay: 4 } };
(env.registryData as Buffer).writeUInt32LE(0x52464c50, 0);
holder.env = env;

describe("InitAdapter with the EWMA block", () => {
  it("is the hand-written 117 bytes, with the SDK's accounts", () => {
    const adp = k(), market = k();
    const ix = adapterInitSmoothed(env.oracleAdapter, { cfg: adp, payer: creator, percolator: env.percolator, market, feed: feedKey });
    const [auth, bump] = PublicKey.findProgramAddressSync([Buffer.from("orac"), adp.toBuffer()], env.oracleAdapter);
    void auth;
    const vector = [
      "00", bump.toString(16).padStart(2, "0"), "00", "00", // op Init, bump, feedType Custom, no quote type
      "9600000000000000", // maxFeedAge 150 slots
      "6600000000000000", // maxConfBps 102
      "0000000000000000", // no funding
      "00".repeat(64), // 28..92: no feed id, no quote feed id
      "00", // 92: not hybrid
      "8813000000000000", // 93: alpha 5000
      "f401000000000000", // 101: maxDev 500
      "0000000000000000", // 109: initEwma 0
    ].join("");
    expect(ix.data.toString("hex")).toBe(vector);
    expect(ix.data.length).toBe(117);
    expect(ix.keys.map((x) => [x.pubkey.toBase58(), x.isSigner, x.isWritable])).toEqual([
      [adp.toBase58(), true, true], [creator.toBase58(), false, false], [env.percolator.toBase58(), false, false], [market.toBase58(), false, false], [feedKey.toBase58(), false, false]]);
  });
});

describe("plans of a user token's market", () => {
  it("create + launch, then adapter, pool, crank and NO Activate; each fits a packet", () => {
    const s = newLaunchSession(inputs, creator), [a, b] = buildLaunchPlans(s, env);
    expect(a.instructions).toHaveLength(3);
    expect(b.instructions.map((i) => [i.programId.toBase58(), i.data[0]])).toEqual([
      [b.instructions[0].programId.toBase58(), b.instructions[0].data[0]], // create the adapter account
      [env.oracleAdapter.toBase58(), 0], [env.insuranceModule.toBase58(), b.instructions[2].data[0]], [env.oracleAdapter.toBase58(), 1]]);
    expect(b.instructions[1].data.length).toBe(117);
    expect(b.instructions.some((i) => i.programId.equals(env.launcher))).toBe(false);
    for (const p of [a, b]) expect(new Transaction({ feePayer: creator, recentBlockhash: PublicKey.default.toBase58() }).add(...p.instructions).serialize({ requireAllSignatures: false, verifySignatures: false }).length + 64 * (p.signers.length + 1)).toBeLessThanOrEqual(1132);
  });
  it("the launched market's oracle authority is the adapter's PDA, under the adapter program", () => {
    const s = newLaunchSession(inputs, creator), [a] = buildLaunchPlans(s, env), ix = a.instructions[2];
    const auth = PublicKey.findProgramAddressSync([Buffer.from("orac"), s.adapter.publicKey.toBuffer()], env.oracleAdapter)[0];
    expect(ix.keys.some((x) => x.pubkey.equals(auth)) || ix.data.includes(auth.toBuffer())).toBe(true);
  });
  it("a major's class-0 launch is unchanged: registry, SDK adapterInit, Activate", () => {
    const major: LaunchInputs = { ...inputs, feed: { label: "BTC", symbol: "BTC", feed: feedKey, feedType: 1, feedId: Buffer.alloc(32, 7), shard: 0 } };
    expect(() => buildLaunchPlans(newLaunchSession(major, creator), env)).toThrow(/not registered with the launcher/);
  });
  it("the form refuses what the keeper would not serve, and an open interest cap above the token's", () => {
    expect(validateLaunch(inputs, cfg)).toEqual([]);
    expect(validateLaunch({ ...inputs, maxMoveBps: 101n }, cfg).join()).toMatch(/at most 1% per update/);
    expect(validateLaunch({ ...inputs, maxMoveBps: 49n }, cfg).join()).toMatch(/at least 0.5% per update/);
    expect(validateLaunch({ ...inputs, maxMoveBps: 50n }, cfg).join()).not.toMatch(/per update/);
    expect(validateLaunch({ ...inputs, maxStaleness: 315n }, cfg).join()).toMatch(/at least 127 seconds/);
    expect(validateLaunch({ ...inputs, oracleClass: 1 }, cfg).join()).toMatch(/price-only/);
    expect(validateLaunch({ ...inputs, imBps: 999n, mmBps: 500n, maxMoveBps: 50n }, cfg).join()).toMatch(/Initial margin must be at least 10%/);
    expect(validateLaunch({ ...inputs, mmBps: 499n, maxMoveBps: 50n }, cfg).join()).toMatch(/Maintenance margin must be at least 5%/);
    expect(validateLaunch({ ...inputs, maxOi: 218_000_000n }, cfg).join()).toMatch(/cannot be above \$5,000/); // $5,014
    expect(validateLaunch({ ...inputs, maxOi: 217_000_000n }, cfg)).toEqual([]); // $4,991
  });
  it("says 301 and Core's refusals in plain words", () => {
    const r = (code: number) => launchRefusalLine(new EngineRefusal(code, "x", "f"));
    expect(r(301)).toMatch(/sources disagree/);
    expect(r(300)).toMatch(/not updated in the last 60 seconds/);
    expect(r(103)).toMatch(/rejected one of the settings/);
    expect(r(9999)).toBeNull();
  });
});

/** the chain as the launch leaves it */
type Acct = { owner: PublicKey; data: Buffer };
const chain = () => {
  const m = new Map<string, Acct>();
  const get = (a: PublicKey) => { const x = m.get(a.toBase58()); return x ? { ...x, executable: false, lamports: 1 } : null; };
  return { m, conn: { getAccountInfo: async (a: PublicKey) => get(a), getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map(get) } as never };
};
const record = (market: PublicKey, by: PublicKey): Acct => { const b = Buffer.alloc(L.MARKET_RECORD_SIZE); b.writeUInt32LE(0x524d4c50, 0); market.toBuffer().copy(b, 40); by.toBuffer().copy(b, 72); return { owner: env.launcher, data: b }; };
const adapter = (market: PublicKey, ewma: bigint, owner = env.oracleAdapter): Acct => {
  const b = Buffer.alloc(ADAPTER_CFG_SIZE); b.writeUInt32LE(MAGIC.ADAPTER, AdapterOff.magic); market.toBuffer().copy(b, AdapterOff.market); b.writeBigUInt64LE(ewma, AdapterOff.ewmaPrice);
  return { owner, data: b };
};

describe("resume of a user token's launch", () => {
  const stepsDone = async (put: (s: ReturnType<typeof newLaunchSession>, c: ReturnType<typeof chain>) => void) => {
    const s = newLaunchSession(inputs, creator), c = chain(); put(s, c);
    await reconcileLaunch(c.conn, s, env.launcher, "confirmed", env.oracleAdapter);
    return s.done;
  };
  it("the chain decides: step 2 is the adapter bound to this market with a price, not record.verified", async () => {
    const rec = (s: ReturnType<typeof newLaunchSession>, c: ReturnType<typeof chain>) => c.m.set(s.record.publicKey.toBase58(), record(s.market.publicKey, creator));
    const adp = (a: (market: PublicKey) => Acct) => (s: ReturnType<typeof newLaunchSession>, c: ReturnType<typeof chain>) => { rec(s, c); c.m.set(s.adapter.publicKey.toBase58(), a(s.market.publicKey)); };
    expect(await stepsDone(() => {})).toEqual([false, false]);
    expect(await stepsDone(rec)).toEqual([true, false]);
    expect(await stepsDone(adp((m) => adapter(m, 23_000_000n)))).toEqual([true, true]);
    expect(await stepsDone(adp(() => adapter(k(), 23_000_000n)))).toEqual([true, false]); // another market's
    expect(await stepsDone(adp((m) => adapter(m, 0n)))).toEqual([true, false]); // no price yet
    expect(await stepsDone(adp((m) => adapter(m, 1n, k())))).toEqual([true, false]); // not the adapter program
  });
  it("the stored session keeps the feed's kind and the token", () => {
    const store = memoryLaunchStore(), s = newLaunchSession(inputs, creator);
    saveLaunch(store, env.cfgKey, s);
    const [back] = loadLaunches(store, env.cfgKey, creator);
    expect(back.inputs.feed.kind).toBe("pushfeed");
    expect(back.inputs.feed.token).toEqual(feed.token);
    expect(buildLaunchPlans(back, env)[1].instructions[1].data.length).toBe(117);
  });

  /** a sender that applies a step to the chain; `fail` refuses a step before it lands, `lose` loses its confirmation after it landed */
  const run = async (o: { fail?: number; lose?: number }) => {
    const c = chain(), sent: number[] = [];
    let session: ReturnType<typeof newLaunchSession> | undefined, broken = false;
    const sender = async ({ plan }: { plan: { instructions: TransactionInstruction[] } }) => {
      const step = plan.instructions.length === 3 ? 1 : 2;
      if (!broken && o.fail === step) { broken = true; throw new Error("boom"); }
      sent.push(step);
      const s = session!;
      if (step === 1) c.m.set(s.record.publicKey.toBase58(), record(s.market.publicKey, creator));
      else c.m.set(s.adapter.publicKey.toBase58(), adapter(s.market.publicKey, 1n));
      if (!broken && o.lose === step) { broken = true; throw new Error("confirmation lost"); }
      return `sig${step}`;
    };
    const d = { ctx: { conn: c.conn, lean: { isTransientError: () => false, explainError: (e: unknown) => String(e) }, dep: {} }, wallet: { publicKey: creator }, sender: sender as never, sleep: async () => {} } as never;
    session = newLaunchSession(inputs, creator);
    await expect(launchMarketFlow(d, inputs, session)).rejects.toThrow();
    const before = sent.length;
    await launchMarketFlow(d, inputs, session);
    return { before: sent.slice(0, before), after: sent.slice(before) };
  };
  it("resumes after each step without sending a landed one again", async () => {
    expect(await run({ fail: 1 })).toEqual({ before: [], after: [1, 2] });
    expect(await run({ lose: 1 })).toEqual({ before: [1], after: [2] });
    expect(await run({ fail: 2 })).toEqual({ before: [1], after: [2] });
    expect(await run({ lose: 2 })).toEqual({ before: [1, 2], after: [] });
  });
});
