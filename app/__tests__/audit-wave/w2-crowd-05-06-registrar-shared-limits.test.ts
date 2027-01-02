// @vitest-environment node
// aw2-app-crowd-1225-05: preflight refusals of one creator do not stop everybody's launches for 10 minutes.
// aw2-app-crowd-1225-06: callers whose address cannot be read do not share one hourly limit.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Keypair, PublicKey, type Connection } from "@solana/web3.js";
import { registerFeed, warmFeed, resetRegistrar, deriveFeedKey, FEED_REST_MS, WARM_EVERY_MS, MAX_REJECTIONS, PAUSE_MS } from "@/lib/feeds/registrar";
import type { FeedEvent } from "@/lib/feeds/user-policy";
import { resetFeedLog, readFeedLog, feedLogComplete } from "@/lib/feeds/feed-log";
import { resetCollectCache } from "@/lib/feeds/collect";
import { FEED_SIZE, TICKET_SIZE } from "@/lib/feeds/pushfeed";
import { RULES } from "@/lib/feeds/rules";

function fakeMintAccount(): { owner: string; data: [string, "base64"] } {
  const b = Buffer.alloc(82);
  b[44] = 6; // decimals
  b[45] = 1; // initialized
  return { owner: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", data: [b.toString("base64"), "base64"] };
}

const SETTINGS = Keypair.generate().publicKey;
/** 25 bp, in hundredths of a basis point at byte 12 */
function fakeSettings(): { owner: string; data: [string, "base64"] } {
  const b = Buffer.alloc(236); b.writeBigUInt64LE(2_500n, 12);
  return { owner: "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C", data: [b.toString("base64"), "base64"] };
}

function fakeCpmmPool(mintA: PublicKey, mintB: PublicKey): { owner: string; data: [string, "base64"] } {
  const b = Buffer.alloc(637);
  Buffer.from([247, 237, 227, 245, 215, 195, 222, 70]).copy(b, 0); // POOL_STATE
  mintA.toBuffer().copy(b, 168);
  mintB.toBuffer().copy(b, 200);
  b[329] = 0; // open
  SETTINGS.toBuffer().copy(b, 8); // the account that states its fee
  return { owner: "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C", data: [b.toString("base64"), "base64"] };
}

const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

describe("aw2-crowd-05 & 06: Feed registrar 10-min global circuit breaker on 3 lagging preflight misses & shared 'unknown' IP bucket", () => {
  const admin = Keypair.generate();
  const program = Keypair.generate().publicKey;
  const set = Keypair.generate().publicKey;
  const ids = { program, set };
  const rentFeed = 5_000_000;
  const rentTicket = 890_880;

  // in the first half minute of an hour nobody may start a feed (TURN_MS): the clock of the machine must not decide that here
  afterEach(() => { vi.useRealTimers(); });
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-27T10:20:00Z") });
    resetRegistrar();
    resetFeedLog();
    resetCollectCache();
  });

  function makeEnv(mints: string[], opts: { preflightLagFails: () => boolean; nowMs?: number }) {
    const baseNow = opts.nowMs ?? Date.now();
    const pools = new Map(mints.map((m) => [m, Keypair.generate().publicKey.toBase58()]));
    const fundedFeeds = new Set(mints.map((m) => deriveFeedKey(admin, set, m).publicKey.toBase58()));
    const createdFeeds = new Set<string>();
    const allocatedTickets = new Set<string>();

    const conn = {
      getBalance: async () => 1_000_000_000, // the admin key has SOL
      getSignaturesForAddress: async () => [],
      getProgramAccounts: async () => [],
      getMultipleAccountsInfo: async (keys: PublicKey[]) =>
        keys.map((k) => (allocatedTickets.has(k.toBase58()) ? { data: Buffer.alloc(1), owner: PublicKey.default, lamports: rentTicket, executable: false } : null)),
      getAccountInfo: async (k: PublicKey) => {
        const s = k.toBase58();
        if (createdFeeds.has(s)) return { data: Buffer.alloc(FEED_SIZE), owner: program, lamports: rentFeed, executable: false };
        if (fundedFeeds.has(s)) return { data: Buffer.alloc(0), owner: PublicKey.default, lamports: rentFeed, executable: false };
        return null;
      },
      getMinimumBalanceForRentExemption: async (sz: number) => (sz === FEED_SIZE ? rentFeed : rentTicket),
      getSlot: async () => 1000,
    } as unknown as Connection;

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("/tokens/v2/search")) {
        const rows = mints.map((m, i) => ({
          id: m,
          symbol: `TKN${i}`,
          name: `Token ${i}`,
          icon: null,
          decimals: 6,
          holderCount: 500,
          isVerified: true,
          firstPool: { createdAt: new Date(baseNow - 48 * 3_600_000).toISOString() },
          usdPrice: 1.0,
        }));
        return new Response(JSON.stringify(rows), { status: 200 });
      }
      if (url.includes("api.dexscreener.com")) {
        const m = mints.find((x) => url.includes(x))!;
        const pool = pools.get(m)!;
        return new Response(
          JSON.stringify([
            {
              pairAddress: pool,
              baseToken: { address: m },
              quoteToken: { address: USDC_MINT },
              liquidity: { usd: 200_000, base: 100_000, quote: 100_000 },
              priceUsd: "1.0",
              priceNative: "1.0",
              pairCreatedAt: baseNow - 48 * 3_600_000,
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes("geckoterminal.com")) {
        return new Response(JSON.stringify({ data: { attributes: { ohlcv_list: [] } } }), { status: 200 });
      }
      // mainnet RPC getMultipleAccounts
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            value: mints.flatMap(() => []), // handled below via body parsing
          },
        }),
        { status: 200 },
      );
    };

    // Proper mainnet RPC handler reading keys from POST body
    const fullFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("mainnet-beta.solana.com")) {
        const body = JSON.parse(String(init?.body ?? "{}")) as { params?: [string[]] };
        const keys = body.params?.[0] ?? [];
        const value = keys.map((k) => {
          if (mints.includes(k)) return fakeMintAccount();
          if (k === SETTINGS.toBase58()) return fakeSettings();
          for (const [m, p] of pools) if (p === k) return fakeCpmmPool(new PublicKey(m), new PublicKey(USDC_MINT));
          return null;
        });
        return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { value } }), { status: 200 });
      }
      return mockFetch(input, init);
    };

    const send = async (_c: Connection, tx: { instructions: { keys: { pubkey: PublicKey }[] }[] }) => {
      if (opts.preflightLagFails()) {
        // Exact web3.js error when skipPreflight:false hits a lagging RPC node that has not yet indexed the creator's rent transfer
        throw new Error("Simulation failed. Message: Transaction simulation failed: Transaction results in an account (1) with insufficient funds for rent.");
      }
      const feedPk = tx.instructions[0]!.keys[0]!.pubkey.toBase58();
      createdFeeds.add(feedPk);
      return `sig_${feedPk.slice(0, 8)}`;
    };

    return { conn, fetch: fullFetch, send };
  }

  it("05-control: when RPC preflight is in sync, feed creation succeeds cleanly", async () => {
    const m1 = Keypair.generate().publicKey.toBase58();
    const env = makeEnv([m1], { preflightLagFails: () => false });
    await readFeedLog(env.conn, ids, 0);
    expect(feedLogComplete(ids)).toBe(true);

    const r = await registerFeed({ conn: env.conn, admin, ids, send: env.send, fetch: env.fetch }, m1, "198.51.100.1");
    expect(r.status).toBe("created");
  });

  it("05-repro: 3 preflight misses from a lagging RPC node trip the 10-minute global circuit breaker, blocking ALL other creators even after the RPC is healthy", async () => {
    const mLag = Keypair.generate().publicKey.toBase58();
    const mHonest = Keypair.generate().publicKey.toBase58();
    let lag = true;
    let now = 1_700_000_000_000;
    const env = makeEnv([mLag, mHonest], { preflightLagFails: () => lag, nowMs: now });
    const clock = () => now;

    // 1 creator retries 3 times (token-launch/flow.ts auto-retries 503 every 1.5s, 3s, 6s!) while a lagging node rejects preflight
    for (let i = 0; i < MAX_REJECTIONS; i++) {
      now += 2_000;
      const r = await registerFeed({ conn: env.conn, admin, ids, send: env.send, fetch: env.fetch, now: clock }, mLag, "203.0.113.1");
      expect(r.status).toBe("unavailable");
    }

    // 10 seconds later, RPC is 100% healthy again!
    lag = false;
    now += 10_000;

    // A completely different honest creator on a different IP tries to launch a different token:
    const rHonest = await registerFeed({ conn: env.conn, admin, ids, send: env.send, fetch: env.fetch, now: clock }, mHonest, "198.51.100.99");

    // EXPECTED: now that RPC is healthy, honest creator succeeds (or at least is not globally locked out for 10 full minutes!).
    // ACTUAL: status === "unavailable", "Starting price feeds is not working right now. Try again in 10 minutes." for PAUSE_MS (600s)!
    expect(rHonest.status).toBe("created");
  });

  it("06-control: with distinct IPs, 6 different creators can each launch a feed (globalPerHour = 25)", async () => {
    const mints = Array.from({ length: 6 }, () => Keypair.generate().publicKey.toBase58());
    const env = makeEnv(mints, { preflightLagFails: () => false });

    for (let i = 0; i < 6; i++) {
      const r = await registerFeed({ conn: env.conn, admin, ids, send: env.send, fetch: env.fetch }, mints[i]!, `198.51.100.${i + 1}`);
      expect(r.status).toBe("created");
    }
  });

  it("06-repro: when getClientIp returns 'unknown' (TRUSTED_PROXY_DEPTH=0 or missing XFF), ALL 300 visitors share one perIpPerHour=5 bucket", async () => {
    const mints = Array.from({ length: RULES.devnet.perIpPerHour + 1 }, () => Keypair.generate().publicKey.toBase58());
    const env = makeEnv(mints, { preflightLagFails: () => false });

    // First 5 launches succeed under ip = "unknown" (what feeds/route.ts passes when getClientIp returns "unknown")
    for (let i = 0; i < RULES.devnet.perIpPerHour; i++) {
      const r = await registerFeed({ conn: env.conn, admin, ids, send: env.send, fetch: env.fetch }, mints[i]!, "unknown");
      expect(r.status).toBe("created");
    }

    // 6th visitor tries to launch (well below globalPerHour = 25):
    const r6 = await registerFeed({ conn: env.conn, admin, ids, send: env.send, fetch: env.fetch }, mints[RULES.devnet.perIpPerHour]!, "unknown");

    // EXPECTED: "unknown" must not pool all visitors into one per-IP cap (just as faucet/route.ts:27 converts "unknown" -> null).
    // ACTUAL: status === "limited" ("You can start 5 price feeds an hour. Try again later.") for every visitor #6..300!
    expect(r6.status).toBe("created");
  });

  // a count that is given back must not mean "send again at once"
  it("presses within a few seconds send nothing more; after that it is tried again", async () => {
    const m = Keypair.generate().publicKey.toBase58();
    let now = 1_700_000_000_000, sends = 0;
    const env = makeEnv([m], { preflightLagFails: () => true, nowMs: now });
    const d = { conn: env.conn, admin, ids, fetch: env.fetch, now: () => now, send: async (c: Connection, tx: never) => { sends++; return env.send(c, tx); } };
    for (let i = 0; i < 20; i++) expect((await registerFeed(d, m, "203.0.113.1")).status).toBe("unavailable");
    expect(sends).toBe(1);
    now += FEED_REST_MS;
    await registerFeed(d, m, "203.0.113.1");
    expect(sends).toBe(2);
  });

  it("a warm note that was refused is not sent again for the same token at once", async () => {
    const m = Keypair.generate().publicKey.toBase58();
    let now = 1_700_000_000_000, sends = 0, event: FeedEvent | undefined;
    const env = makeEnv([m], { preflightLagFails: () => false, nowMs: now });
    await registerFeed({ conn: env.conn, admin, ids, fetch: env.fetch, now: () => now, send: env.send, warm: (e) => { event = e; } }, m, "203.0.113.1", true);
    const d = { conn: { getBalance: async () => 10_000_000_000 } as unknown as Connection, admin, ids, now: () => now, send: async () => { sends++; throw new Error("Transaction simulation failed: insufficient funds"); } };
    for (let i = 0; i < 20; i++) expect(await warmFeed(d, event!, "203.0.113.1")).toBe(false);
    expect(sends).toBe(1);
    now += WARM_EVERY_MS;
    await warmFeed(d, event!, "203.0.113.1");
    expect(sends).toBe(2);
  });
});
