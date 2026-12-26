// @vitest-environment node
/** The markets table lists strictly by the SDK's findMarketRecord verdict (`listable`), one 12-arg read per candidate. */
import { describe, it, expect, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { companions } from "@percolator/lean";
import bs58 from "bs58";

const L = companions.launcher;
const k = () => Keypair.generate().publicKey;
const cfgKey = k(), prog = k();
const recBuf = (market: PublicKey, cfg: PublicKey) => {
  const b = Buffer.alloc(L.MARKET_RECORD_SIZE); b.writeUInt32LE(0x524d4c50, 0); b[5] = 1; cfg.toBuffer().copy(b, 8); market.toBuffer().copy(b, 40); return b;
};
const A = k(), B = k(), C = k(), recA = k(), recB = k(), recC = k();
const find = vi.fn(async (m: PublicKey) => {
  const rec = L.parseMarketRecord(recBuf(m, cfgKey));
  const addr = m.equals(A) ? recA : m.equals(B) ? recB : recC;
  return [{ address: addr, record: rec, verdict: { ours: m.equals(A), launchedByUs: true, verified: true, listable: m.equals(A), why: m.equals(A) ? undefined : "mark off the source" } }];
});
vi.mock("@percolator/lean", async (orig) => ({ ...(await orig<typeof import("@percolator/lean")>()), parseMarket: () => ({ statusName: "Active", markPrice: 150_000_000n, tradeFeeBps: 10n, liqFeeBps: 50n, imBps: 1_000n, mmBps: 500n, minMm: 1_000n, fundingCfg: 0n }) }));
vi.mock("@/lib/engine/addons/client", () => ({ companionClient: () => ({ findMarketRecord: find }) }));
import { listLauncherMarkets } from "@/lib/engine/addons/launcher/reads";

describe("listLauncherMarkets", () => {
  it("keeps only records the SDK verdict calls listable; a record under another cfg is not even read", async () => {
    const mkt = Buffer.alloc(464); mkt.writeUInt32LE(0x504b544d, 0);
    const conn = {
      getProgramAccounts: async (_p: PublicKey, o: { filters: { dataSize: number; memcmp: { offset: number; bytes: string } }[] }) => {
        expect(o.filters[0].dataSize).toBe(272);
        expect(o.filters[1].memcmp.bytes).toBe(bs58.encode(Buffer.from([0x50, 0x4c, 0x4d, 0x52])));
        return [{ pubkey: recA, account: { owner: prog, data: recBuf(A, cfgKey) } }, { pubkey: recB, account: { owner: prog, data: recBuf(B, cfgKey) } }, { pubkey: recC, account: { owner: prog, data: recBuf(C, k()) } }];
      },
      getAccountInfo: async () => ({ data: mkt, owner: prog }),
      getMultipleAccountsInfo: async (ks: unknown[]) => ks.map(() => ({ data: mkt, owner: prog })),
    };
    const ctx = { conn, dep: { launcher: { program: prog, cfg: cfgKey } } } as never;
    const out = await listLauncherMarkets(ctx).catch((e) => e);
    expect(find).toHaveBeenCalledTimes(2); // A and B; C's cfg is not canonical
    expect(find.mock.calls.map((c) => c[0].toBase58()).sort()).toEqual([A.toBase58(), B.toBase58()].sort());
    expect(out.map((m: { market: PublicKey }) => m.market.toBase58())).toEqual([A.toBase58()]); // B: verdict not listable (mark off the source)
    expect(out[0]).toMatchObject({ verified: true, markPrice: 150_000_000n, creatorBps: 10_000n - 0n, oracleClass: 0 });
  });
});
