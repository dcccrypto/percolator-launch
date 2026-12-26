// @vitest-environment node
/** Final review, pack B, 7: guards that held and that no row noticed when they were taken out. Numbers are written out here on purpose, not read from the code they check. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ tokenIconUrl: vi.fn(async (_m: string) => "https://cdn.example/a.png" as string | null) }));
vi.mock("@/lib/feeds/collect", async (o) => ({ ...(await o<object>()), tokenIconUrl: mocks.tokenIconUrl }));
vi.mock("@/lib/token-logo", () => ({ resolveTokenLogo: async () => null }));
vi.mock("@/lib/token-image", () => ({ fetchImage: async () => ({ body: Buffer.from([0x89, 0x50, 0x4e, 0x47]), type: "image/png" }) }));
import { GET, __resetIconsForTest } from "@/app/api/lean/token-icon/[mint]/route";
import { POST } from "@/app/api/lean/client-error/route";
import { batchLimitOk, resetErrorLimits } from "@/app/api/lean/client-error/core";
import { costBlock, COSTS_MORE, FUNDING_STAYS, marketCostsMore } from "@/lib/engine/addons/launcher/token-costs";
import { resetCollectCache } from "@/lib/feeds/collect";
import { resetFeedLog } from "@/lib/feeds/feed-log";
import { registerFeed, resetRegistrar, warmFeed, type Deps } from "@/lib/feeds/registrar";
import type { FeedEvent } from "@/lib/feeds/user-policy";
import { Chain, NOW, World } from "../feeds/world";

const HOUR = 3_600_000;

describe("pictures: one caller's first looks", () => {
  beforeEach(() => { __resetIconsForTest(); mocks.tokenIconUrl.mockClear(); });
  const look = async (ip: string) => { const mint = Keypair.generate().publicKey.toBase58(); return (await GET(new NextRequest(`http://localhost/api/lean/token-icon/${mint}`, { headers: { "x-forwarded-for": ip } }), { params: Promise.resolve({ mint }) })).status; };
  it("200 a minute go out for one caller, the next one is not looked up; somebody else still gets a picture", async () => {
    for (let i = 0; i < 200; i++) expect(await look("198.51.100.1")).toBe(200);
    expect(await look("198.51.100.1")).not.toBe(200); expect(mocks.tokenIconUrl).toHaveBeenCalledTimes(200);
    expect(await look("203.0.113.1")).toBe(200);
  });
});

describe("error reports in batches", () => {
  beforeEach(() => { resetErrorLimits(); vi.spyOn(console, "error").mockImplementation(() => {}); });
  it("300 an hour from one caller, 6,000 from all; an hour later again", () => {
    for (let i = 0; i < 300; i++) expect(batchLimitOk("a", NOW)).toBe(true);
    expect(batchLimitOk("a", NOW)).toBe(false); expect(batchLimitOk("b", NOW)).toBe(true); expect(batchLimitOk("a", NOW + HOUR)).toBe(true);
    resetErrorLimits(); for (let i = 0; i < 6_000; i++) expect(batchLimitOk(null, NOW)).toBe(true);
    expect(batchLimitOk("c", NOW)).toBe(false); expect(batchLimitOk("c", NOW + HOUR)).toBe(true);
  });
  it("the route goes by it", async () => {
    vi.stubEnv("LEAN_ERROR_FALLBACK", "1");
    try {
      const send = async (ip: string) => (await POST(new NextRequest("http://localhost/api/lean/client-error", { method: "POST", headers: { host: "localhost", origin: "http://localhost", "x-forwarded-for": ip }, body: JSON.stringify({ v: 1, src: "browser", visit: "abcdefgh12345678", events: [{ kind: "error", msg: "x", page: "/", at: 1 }] }) }))).status;
      const first = await send("198.51.100.1"); expect(first).not.toBe(429);
      for (let i = 1; i < 300; i++) batchLimitOk("198.51.100.1"); // the rest of that caller's hour
      if (first !== 400) { expect(await send("198.51.100.1")).toBe(429); expect(await send("203.0.113.1")).toBe(first); }
      expect(first).toBe(204);
    } finally { vi.unstubAllEnvs(); }
  });
});

describe("notes that a token is being looked at", () => {
  it("30 an hour in all, whoever asks: each costs the admin key a fee", async () => {
    resetCollectCache(); resetFeedLog(); resetRegistrar();
    const w = new World(), c = new Chain(); let t = NOW; c.now = () => t;
    const deps = (o: Partial<Deps> = {}): Deps => ({ conn: c.conn, admin: c.admin, ids: { program: c.program, set: c.set }, send: c.send, fetch: w.fetch, now: () => t, ...o });
    let q = 0; const event = async (): Promise<FeedEvent> => { let e: FeedEvent | undefined; await registerFeed(deps({ warm: (x) => { e = x; } }), w.add().mint, `q${q++}`, true); return e!; };
    let sent = 0; for (let i = 0; i < 34; i++) if (await warmFeed(deps(), await event(), `ip${i}`)) sent++;
    expect([sent, c.sent.length]).toEqual([30, 30]);
    t += HOUR; expect(await warmFeed(deps(), await event(), "ip0")).toBe(true);
  }, 30_000);
});

describe("what a market here may cost at most", () => {
  // trading fee 0.1 %, liquidation fee 0.5 %, margin to keep 10 %, 0.001 USDC at least, margin to open 20 %; funding 0.05 % in 8 hours, fading in 3,600 slots; pool: spread 3 %, crowding 2 %
  const funding = (bps: bigint, fade: bigint) => (bps << 32n) | (fade << 48n);
  const M = { tradeFeeBps: 10n, liqFeeBps: 50n, mmBps: 1_000n, minMm: 1_000n, imBps: 2_000n, fundingCfg: funding(5n, 3_600n) }, POOL = { spreadBps: 300n, utilMaxBps: 200n };
  it("exactly at every cap it is a market of this app", () => { expect(marketCostsMore(M, POOL)).toBe(false); expect(marketCostsMore(M, null)).toBe(false); expect(costBlock(false, { market: M, cfg: POOL })).toBeNull(); });
  it.each(["tradeFeeBps", "liqFeeBps", "mmBps", "minMm", "imBps"] as const)("one more of %s and it is not", (k) => { const m = { ...M, [k]: M[k] + 1n }; expect(marketCostsMore(m, POOL)).toBe(true); expect(costBlock(false, { market: m, cfg: POOL })).toBe(COSTS_MORE); });
  it.each(["spreadBps", "utilMaxBps"] as const)("one more of the pool's %s and it is not", (k) => { const p = { ...POOL, [k]: POOL[k] + 1n }; expect(marketCostsMore(M, p)).toBe(true); expect(costBlock(false, { market: M, cfg: p })).toBe(COSTS_MORE); });
  it("more funding, or funding that stays longer or for good, and it is not", () => {
    expect(marketCostsMore({ ...M, fundingCfg: funding(6n, 3_600n) }, POOL)).toBe(true);
    for (const f of [funding(5n, 3_601n), funding(1n, 0n)]) { expect(marketCostsMore({ ...M, fundingCfg: f }, POOL)).toBe(true); expect(costBlock(true, { market: { ...M, fundingCfg: f }, cfg: POOL })).toBe(FUNDING_STAYS); }
  });
});
