// @vitest-environment node
/** D3 (devnet): a launched, verified market whose Pyth feed is older than 60 s must stay in the table as "waiting for the price feed", not vanish. */
import { describe, it, expect, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { companions } from "@percolator/lean";

const L = companions.launcher;
const k = () => Keypair.generate().publicKey;
const cfgKey = k(), prog = k(), S = k(), M = k(), recS = k(), recM = k();
const recBuf = (market: PublicKey) => { const b = Buffer.alloc(L.MARKET_RECORD_SIZE); b.writeUInt32LE(0x524d4c50, 0); b[5] = 1; cfgKey.toBuffer().copy(b, 8); market.toBuffer().copy(b, 40); return b; };
const STALE = "oracle price not obtained (leg X fails the freshness clause (publishTime 1, now 99, max age 60 s, postedSlot 1, slot 9)): distance to the source not checked";
const find = vi.fn(async (m: PublicKey) => [{ address: m.equals(S) ? recS : recM, record: L.parseMarketRecord(recBuf(m)),
  verdict: m.equals(S) ? { ours: false, launchedByUs: true, verified: true, listable: false, why: STALE } : { ours: false, launchedByUs: true, verified: true, listable: false, why: "mark 1 and source price 9 fail markBandOk" } }]);
vi.mock("@percolator/lean", async (orig) => ({ ...(await orig<typeof import("@percolator/lean")>()), parseMarket: () => ({ statusName: "Active", markPrice: 45_000_000_000n, tradeFeeBps: 10n, liqFeeBps: 50n, imBps: 1_000n, mmBps: 500n, minMm: 1_000n, fundingCfg: 0n }) }));
vi.mock("@/lib/engine/addons/client", () => ({ companionClient: () => ({ findMarketRecord: find }) }));
import { listLauncherMarkets } from "@/lib/engine/addons/launcher/reads";

describe("launcher list while the feed is stale", () => {
  it("keeps the market whose only blocker is a stale feed, marked waiting; still drops one whose mark is off the source", async () => {
    const mkt = Buffer.alloc(464); mkt.writeUInt32LE(0x504b544d, 0);
    const conn = { getProgramAccounts: async () => [{ pubkey: recS, account: { owner: prog, data: recBuf(S) } }, { pubkey: recM, account: { owner: prog, data: recBuf(M) } }], getAccountInfo: async () => ({ data: mkt, owner: prog }), getMultipleAccountsInfo: async (ks: unknown[]) => ks.map(() => ({ data: mkt, owner: prog })) };
    const out = await listLauncherMarkets({ conn, dep: { launcher: { program: prog, cfg: cfgKey } } } as never);
    expect(out.map((m) => m.market.toBase58())).toEqual([S.toBase58()]);
    expect(out[0]).toMatchObject({ verified: false, waiting: "price feed older than 60 s" });
  });
});
