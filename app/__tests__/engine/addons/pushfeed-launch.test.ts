// @vitest-environment node
/** A user token's feed cannot launch a market (the price feed is always the relay). What stays: the stored session, plain refusals, and resume after each step of a launch. */
import { describe, it, expect, vi } from "vitest";
import { Keypair, PublicKey, type TransactionInstruction } from "@solana/web3.js";
import { MAGIC, MARKET_SIZE, companions } from "@percolator/lean";
import { buildLaunchPlans, newLaunchSession, userLaunchFeed, validateLaunch, DEFAULT_LAUNCH, USER_LAUNCH, type LaunchEnv, type LaunchInputs } from "@/lib/engine/addons/launcher/plans";
import { memoryLaunchStore, saveLaunch, loadLaunches } from "@/lib/engine/addons/launcher/store";
import { launchMarketFlow, launchRefusalLine } from "@/lib/engine/addons/launcher/flows";
import { EngineRefusal } from "@/lib/engine/send";

const holder = vi.hoisted(() => ({ env: null as unknown }));
vi.mock("@/lib/engine/addons/launcher/plans", async (o) => ({ ...(await o<typeof import("@/lib/engine/addons/launcher/plans")>()), launchEnv: async () => holder.env }));

const { launcher: L, feedRelay: F } = companions;
const k = () => Keypair.generate().publicKey;
const creator = k(), feedKey = k(), majorFeed = k(), mint = k().toBase58();
const feed = userLaunchFeed({ feed: feedKey.toBase58(), mint, symbol: "BONK", displaySymbol: "1MBONK", unitExp: -12, tier: "thin", flags: ["unverified"], oiCapUsd: 5_000 });
const inputs: LaunchInputs = { feed, feedPrice: 23_000_000n, ...USER_LAUNCH, maxOi: 100_000_000n };
const major: LaunchInputs = { feed: { label: "BTC", symbol: "BTC", feed: majorFeed, feedType: 1, feedId: Buffer.alloc(32, 7), shard: 0 }, feedPrice: 100_000_000n, ...DEFAULT_LAUNCH };
const cfg = { protocolBps: 2000n, bufferBps: 1200n, minTradeFeeBps: 5n, bufCooldown: 0n, bufDelay: 300n, protocolOwner: k() } as LaunchEnv["cfg"];
const registryData = (() => { const b = Buffer.alloc(L.FEED_REGISTRY_SIZE); b.writeUInt32LE(0x52464c50, 0); b.writeBigUInt64LE(1n, 8); majorFeed.toBuffer().copy(b, 64); return b; })();
const relayRootData = (() => { const b = Buffer.alloc(F.ROOT_SIZE); b.writeUInt32LE(0x54525246, 0); b.writeBigUInt64LE(1n, 8); majorFeed.toBuffer().copy(b, 192); return b; })();
const env: LaunchEnv = { launcher: k(), cfgKey: k(), cfg, percolator: k(), dex: k(), quoteMint: k(), insuranceModule: k(), feedRelay: k(), registry: k(), registryData, relayRoot: k(), relayRootData, gate: null, rent: { record: 1, market: 2, relay: 4 } };
holder.env = env;

describe("a user token's own feed", () => {
  it("is refused by the form and by the plan builder", () => {
    expect(validateLaunch(inputs, cfg)).toEqual(["Markets run on BTC, SOL and ETH for now. Other tokens are not open yet."]);
    expect(() => buildLaunchPlans(newLaunchSession(inputs, creator), env)).toThrow(/not available yet/);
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
const active = (): Acct => { const b = Buffer.alloc(MARKET_SIZE); b.writeUInt32LE(MAGIC.MARKET, 0); return { owner: env.percolator, data: b }; };
const record = (market: PublicKey, by: PublicKey, verified = 0): Acct => { const b = Buffer.alloc(L.MARKET_RECORD_SIZE); b.writeUInt32LE(0x524d4c50, 0); b[5] = verified; market.toBuffer().copy(b, 40); by.toBuffer().copy(b, 72); return { owner: env.launcher, data: b }; };

describe("a stored launch and its resume", () => {
  it("the stored session keeps the feed's kind and the token", () => {
    const store = memoryLaunchStore(), s = newLaunchSession(inputs, creator);
    saveLaunch(store, env.cfgKey, s);
    const [back] = loadLaunches(store, env.cfgKey, creator);
    expect(back.inputs.feed.kind).toBe("pushfeed");
    expect(back.inputs.feed.token).toEqual(feed.token);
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
      if (step === 1) { c.m.set(s.record.publicKey.toBase58(), record(s.market.publicKey, creator)); c.m.set(s.market.publicKey.toBase58(), active()); }
      else c.m.set(s.record.publicKey.toBase58(), record(s.market.publicKey, creator, 2)); // step 2 landed: activated
      if (!broken && o.lose === step) { broken = true; throw new Error("confirmation lost"); }
      return `sig${step}`;
    };
    const d = { ctx: { conn: c.conn, lean: { isTransientError: () => false, explainError: (e: unknown) => String(e) }, dep: {} }, wallet: { publicKey: creator }, sender: sender as never, sleep: async () => {} } as never;
    session = newLaunchSession(major, creator);
    await expect(launchMarketFlow(d, major, session)).rejects.toThrow();
    const before = sent.length;
    await launchMarketFlow(d, major, session);
    return { before: sent.slice(0, before), after: sent.slice(before) };
  };
  it("resumes after each step without sending a landed one again", async () => {
    expect(await run({ fail: 1 })).toEqual({ before: [], after: [1, 2] });
    expect(await run({ lose: 1 })).toEqual({ before: [1], after: [2] });
    expect(await run({ fail: 2 })).toEqual({ before: [1], after: [2] });
    expect(await run({ lose: 2 })).toEqual({ before: [1, 2], after: [] });
  });
});
