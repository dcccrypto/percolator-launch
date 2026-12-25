// @vitest-environment happy-dom
/** Prices that no second server confirms, the token a chart asks for, and names that differ only in case. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { NextRequest } from "next/server";
import bs58 from "bs58";
import { MktOff, MARKET_SIZE, MAGIC, companions } from "@percolator/lean";

const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: 5_000_000_000n as bigint | null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanAccount: () => ({ ...acc, actions: { busy: null }, refresh: async () => {} }),
  useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }),
}));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));

import { Lane, basePrice, closeFrom, type Desk, type Socket } from "@/lib/engine/addons/seat/servers";
import { priceNow } from "@/lib/engine/addons/seat/cost";
import { SeatTicket } from "@/components/lean/addons/SeatTicket";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import { readMarketItems, type MarketItem } from "@/lib/engine/addons/views/read";
import { GET as getChart } from "@/app/api/chart/[mint]/route";
import { TOKEN_TERMS, TOKEN_RELAY } from "@/lib/engine/addons/token-launch/terms";
import { FEED_MAGIC } from "@/lib/feeds/pushfeed";
import { resetFeedCache, FEED_SIZE } from "@/lib/feeds/client";
import { forgetScans } from "@/lib/engine/scan";
import { invalidateReads } from "@/lib/engine/poll";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const { launcher: L, feedRelay: F } = companions;
const U = 1_000_000n;
const k = () => Keypair.generate().publicKey;
const P = fixtureLimits.market.markPrice; // $100.00 (100_000_000n)

class FakeSocket implements Socket {
  readyState = 1;
  sent: Record<string, unknown>[] = [];
  onopen: Socket["onopen"] = null;
  onmessage: Socket["onmessage"] = null;
  onclose: Socket["onclose"] = null;
  onerror: Socket["onerror"] = null;
  constructor(readonly url: string) {}
  send(s: string) { this.sent.push(JSON.parse(s)); }
  close() { this.onclose?.(); }
  say(x: unknown) { this.onmessage?.({ data: typeof x === "string" ? x : JSON.stringify(x) }); }
}

beforeEach(() => {
  acc.wallet = k();
  acc.tokenBalance = 5_000n * U;
  resetFeedCache();
  forgetScans();
  invalidateReads();
});
afterEach(() => {
  cleanup();
  __forgetTypedForTest();
  vi.unstubAllGlobals();
});

describe("Lane.state(pool).prices omits agree() — incomplete fix of Round-1 G-6b", () => {
  it("when two servers disagree by 100% ($100 vs $200, > 500 bps AGREE_BPS), Lane.state(pool).prices must be empty just like Lane.live() is stopped", () => {
    const cfg = k(), seat = k(), portfolio = k();
    const desk: Desk & { portfolio: PublicKey } = { pool: cfg, seat, portfolio };
    const made: FakeSocket[] = [];
    const urls = ["ws://a", "ws://b", "ws://c"];
    const lane = new Lane(urls, (u) => { const f = new FakeSocket(u); made.push(f); return f; });
    lane.open(desk);
    // Servers 0 and 1 are up; Server 2 is offline
    made[0]!.onopen?.();
    made[1]!.onopen?.();
    made[0]!.say({ t: "ready", pool: cfg.toBase58(), slot: "100", price: "100000000", capUsd: "5000000000", minUsd: "1000000" });
    made[1]!.say({ t: "ready", pool: cfg.toBase58(), slot: "100", price: "200000000", capUsd: "5000000000", minUsd: "1000000" });

    // Lane.live() correctly rejects the 100% disagreement:
    expect(lane.live(cfg)).toEqual({ px: null, state: "stopped" });
    // Lane.state() MUST also reject the disagreement instead of leaking [100e6, 200e6] into SeatTicket & LeanChart!
    expect(lane.state(cfg).prices).toEqual([]);
  });

  it("SeatTicket fed Lane.state().prices on 100% server disagreement must NOT display fabricated $150 midpoint or submit a >$200 buy limit", () => {
    const cfg = k(), seat = k(), portfolio = k();
    const deskArg: Desk & { portfolio: PublicKey } = { pool: cfg, seat, portfolio };
    const made: FakeSocket[] = [];
    const lane = new Lane(["ws://a", "ws://b", "ws://c"], (u) => { const f = new FakeSocket(u); made.push(f); return f; });
    lane.open(deskArg);
    made[0]!.onopen?.();
    made[1]!.onopen?.();
    made[0]!.say({ t: "ready", pool: cfg.toBase58(), slot: "1000", price: "100000000", capUsd: "5000000000", minUsd: "1000000" });
    made[1]!.say({ t: "ready", pool: cfg.toBase58(), slot: "1000", price: "200000000", capUsd: "5000000000", minUsd: "1000000" });

    const laneState = lane.state(cfg);
    const sent: { worst: bigint }[] = [];
    const item = {
      address: k(), label: "NEET", asset: "NEET", markPrice: P, limitsInput: fixtureLimits,
      limits: { spreadBps: 100n, roomBuy: 1_000n * U, roomSell: 1_000n * U },
      margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n },
      riskCfg: cfg, position: null, status: 0, funding: { kind: "none" }, trading: { stage: "ready" },
    } as unknown as MarketItem;
    const d = {
      // Short 10 contracts at $100 mark so buying reduces (closing) and bypasses tooFarApart
      view: { address: seat, seat: { asked: false, askTime: 0n, askSlot: 0n, keys: [], portfolio }, account: { equity: 500n * U, capital: 500n * U, lockedMargin: 0n, positions: [{ side: "short", size: 10n * U, notional: 1_000n * U, pnl: 0n }] } },
      readError: null, lane: laneState, mayTrade: true, knows: true, myKey: null, busy: null, status: null,
      trade: async (w: { worst: bigint }) => { sent.push(w); return true; },
      enter: async () => true, leave: async () => true, close: async () => true, askClose: async () => true,
      removeKey: async () => true, settleClose: async () => true, dropClose: async () => true, clear: async () => true,
    } as unknown as SeatDesk;

    render(<SeatTicket it={item} d={d} buys={true} setBuys={() => {}} />);
    const shownPrice = screen.getByTestId("seat-price").textContent;
    fireEvent.change(screen.getByTestId("seat-size-input"), { target: { value: "50" } });
    fireEvent.click(screen.getByTestId("seat-submit"));
    // Must NOT display fabricated $150.00 midpoint AND must NOT submit a >$200 buy-to-close limit (derived from the $200 outlier)
    expect({ shownPrice, worstUsd: sent[0] ? Number(sent[0].worst) / 1e6 : null }).toEqual({ shownPrice: "$100.00", worstUsd: expect.any(Number) });
    expect(sent[0]!.worst).toBeLessThan(110n * U);
  });
});

describe("one reading of the servers' price", () => {
  it("the number on the page, the chart, the ticket and the limit of a close are made of the same words, whatever the servers say and however old it is", () => {
    let now = 1_000_000, a = 7, lives = 0; const rnd = (n: number) => { a = (Math.imul(a, 1103515245) + 12345) >>> 0; return (a >>> 8) % n; };
    const pool = k(), made: FakeSocket[] = [], lane = new Lane(["ws://a", "ws://b", "ws://c"], (u) => { const f = new FakeSocket(u); made.push(f); return f; }, () => now);
    const shut = lane.open({ pool, seat: k(), portfolio: null }), off = lane.watch(pool); made.forEach((m) => m.onopen?.());
    for (let i = 0; i < 3_000; i++) {
      now += rnd(1_800); const from = made[rnd(3)]!;
      if (rnd(4)) from.say({ t: "ready", pool: pool.toBase58(), slot: `${100 + i}`, price: `${[0n, P, P + BigInt(rnd(4_000_000)), P * 2n][rnd(4)]}`, capUsd: "1000", minUsd: "1", ageMs: [0, 500, 7_000, 9_000][rnd(4)] });
      const eye = lane.live(pool), said = lane.state(pool).prices;
      expect([eye.state === "live", eye.px]).toEqual([said.length > 0, said.length ? priceNow(said, 0n) : null]); if (!said.length) continue; lives++;
      // and what is signed starts from no price that is not among them, or the market's own
      for (const buys of [true, false]) { expect([...said, P]).toContain(basePrice(said, P, buys)); const f = closeFrom(said, P, buys); if (f !== null) expect(f).toBe(basePrice(said, P, buys)); }
    }
    expect(lives).toBeGreaterThan(200); off(); shut();
  });
});

describe("GET /api/chart/[mint] omits &token=<mint> on GeckoTerminal OHLCV request", () => {
  it("OHLCV URL must include token=<canonicalMint> so quote-side tokens do not receive the base token's candles", async () => {
    const mint = k().toBase58(), pool = k().toBase58();
    const urls: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      urls.push(url);
      if (url.includes("include=top_pools")) {
        return new Response(JSON.stringify({
          data: { relationships: { top_pools: { data: [{ id: `solana_${pool}` }] } } },
          included: [{ id: `solana_${pool}`, attributes: { address: pool } }],
        }), { status: 200 });
      }
      return new Response(JSON.stringify({ data: { attributes: { ohlcv_list: [[2000, 1, 2, 0.5, 1.5, 100]] } } }), { status: 200 });
    }));

    const res = await getChart(new NextRequest(`http://localhost/api/chart/${mint}?tf=1h`), { params: Promise.resolve({ mint }) });
    expect(res.status).toBe(200);
    const ohlcvUrl = urls.find((u) => u.includes("/ohlcv/"));
    expect(ohlcvUrl).toBeDefined();
    expect(new URL(ohlcvUrl!).searchParams.get("token")).toBe(mint);
  });
});

describe("readMarketItems taken-name check is case-sensitive", () => {
  it("a user token with mixed-case symbol 'Sol' must be disambiguated with its mint beside official 'SOL'", async () => {
    const prog = { percolator: k(), dex: k(), launcher: k(), cfg: k(), creator: k(), pushfeed: k(), relay: k(), registrar: k(), set: k() };
    const officialMkt = k(), userMkt = k(), relayAddr = k(), feedKey = k(), userMint = k().toBase58();
    const u64 = (b: Buffer, o: number, v: bigint) => b.writeBigUInt64LE(v, o);

    const makeMarket = (auth: PublicKey) => {
      const m = Buffer.alloc(MARKET_SIZE);
      m.writeUInt32LE(MAGIC.MARKET, MktOff.magic);
      prog.dex.toBuffer().copy(m, MktOff.dex);
      auth.toBuffer().copy(m, MktOff.oracleAuth);
      u64(m, MktOff.markPrice, 100_000_000n);
      u64(m, MktOff.maxOi, 100_000_000n);
      u64(m, MktOff.lastOracleSlot, 4_900n);
      u64(m, MktOff.maxStaleness, TOKEN_TERMS.maxStaleness);
      u64(m, MktOff.maxMoveBps, TOKEN_TERMS.maxMoveBps);
      u64(m, MktOff.imBps, TOKEN_TERMS.imBps);
      u64(m, MktOff.mmBps, TOKEN_TERMS.mmBps);
      u64(m, MktOff.tradeFeeBps, TOKEN_TERMS.tradeFeeBps);
      u64(m, MktOff.liqFeeBps, TOKEN_TERMS.liqFeeBps);
      u64(m, MktOff.minMm, TOKEN_TERMS.minMm);
      u64(m, MktOff.marketId, 1n);
      return m;
    };

    const relayBuf = Buffer.alloc(F.RELAY_CFG_SIZE);
    relayBuf.writeUInt32LE(0x594c5246, 0);
    relayBuf[4] = F.RELAY_VERSION;
    relayBuf[5] = F.SOURCE_PUSH;
    relayBuf[6] = TOKEN_RELAY.mode;
    for (const [at, key] of [[8, prog.percolator], [72, feedKey], [104, prog.pushfeed], [136, prog.set], [168, prog.registrar], [232, userMkt]] as const) {
      key.toBuffer().copy(relayBuf, at);
    }
    u64(relayBuf, 200, TOKEN_RELAY.maxSourceAge);
    u64(relayBuf, 208, TOKEN_RELAY.maxConfBps);
    u64(relayBuf, 304, TOKEN_RELAY.multBps);
    u64(relayBuf, 312, TOKEN_RELAY.minFundDt);

    const feedBuf = Buffer.alloc(FEED_SIZE);
    feedBuf.write(FEED_MAGIC, 0);
    feedBuf.write("PFDA", 32);
    prog.set.toBuffer().copy(feedBuf, 40);
    u64(feedBuf, 8, 100_000_000n);
    u64(feedBuf, 24, 4_990n);
    u64(feedBuf, 512, 100_000_000n);
    u64(feedBuf, 528, 25_000_000_000n);

    const recBuf = Buffer.alloc(L.MARKET_RECORD_SIZE);
    recBuf.writeUInt32LE(0x524d4c50, 0);
    recBuf[5] = 0;
    recBuf[6] = L.ORACLE_CLASS.feedRelay;
    prog.cfg.toBuffer().copy(recBuf, 8);
    userMkt.toBuffer().copy(recBuf, 40);
    prog.creator.toBuffer().copy(recBuf, 72);
    relayAddr.toBuffer().copy(recBuf, 176);

    const rows = [
      { key: officialMkt, owner: prog.percolator, data: makeMarket(k()) },
      { key: userMkt, owner: prog.percolator, data: makeMarket(F.deriveRelayPda(prog.relay, relayAddr)[0]) },
      { key: relayAddr, owner: prog.relay, data: relayBuf },
      { key: feedKey, owner: prog.pushfeed, data: feedBuf },
      { key: k(), owner: prog.launcher, data: recBuf },
    ];
    const byKey = new Map(rows.map((r) => [r.key.toBase58(), { owner: r.owner, data: r.data, lamports: 1, executable: false }]));
    const conn = {
      getSlot: async () => 5_000,
      getAccountInfo: async (pk: PublicKey) => byKey.get(pk.toBase58()) ?? null,
      getMultipleAccountsInfo: async (pks: PublicKey[]) => pks.map((pk) => byKey.get(pk.toBase58()) ?? null),
      getProgramAccounts: async (owner: PublicKey, opts?: { filters?: { dataSize?: number; memcmp?: { offset: number; bytes: string } }[] }) =>
        rows
          .filter((r) => r.owner.equals(owner))
          .filter((r) => (opts?.filters ?? []).every((f) =>
            (f.dataSize === undefined || r.data.length === f.dataSize) &&
            (!f.memcmp || r.data.subarray(f.memcmp.offset, f.memcmp.offset + bs58.decode(f.memcmp.bytes).length).equals(Buffer.from(bs58.decode(f.memcmp.bytes)))),
          ))
          .map((r) => ({ pubkey: r.key, account: { owner: r.owner, data: r.data, lamports: 1, executable: false } })),
    };

    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      program: prog.pushfeed.toBase58(),
      set: prog.set.toBase58(),
      feeds: [{ feed: feedKey.toBase58(), mint: userMint, symbol: "Sol", displaySymbol: "Sol", unitExp: -6, tier: "thin", flags: [] }],
    }), { status: 200 })));

    const ctx = {
      conn,
      dep: { launcher: { program: prog.launcher, cfg: prog.cfg }, feedRelay: prog.relay, pushFeed: prog.pushfeed, relayRoot: prog.registrar },
      lean: {
        deployment: {
          dex: prog.dex,
          programs: { percolator: prog.percolator },
          markets: { "SOL-PERP": { address: officialMkt, symbol: "SOL-PERP" } },
        },
        getMarkets: async () => [{ address: officialMkt, symbol: "SOL-PERP" }],
      },
    } as never;

    const items = await readMarketItems(ctx, null);
    const spoof = items.find((x) => x.address.equals(userMkt));
    expect(spoof).toBeDefined();
    // Official market has asset "SOL"; user token "Sol" MUST carry its mint suffix "(xxxx)"!
    expect(spoof!.label).toContain(`(${userMint.slice(0, 4)})`);
  });
});
