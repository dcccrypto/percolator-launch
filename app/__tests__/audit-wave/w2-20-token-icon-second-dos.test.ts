// @vitest-environment node
/**
 * Repro + Control for Idea #17:
 * `app/api/lean/token-icon/[mint]/route.ts:16-17,36`:
 * `SECOND_PER_MIN = 10` is a global counter across all callers (not per-IP).
 * A single unauthenticated attacker sends 10 GET requests for random valid base58 mints that miss
 * the first icon source -> burns all 10 `maySecond()` slots for 60 s.
 * Immediately afterwards, an honest user requesting a real token whose icon lives on the 2nd source
 * (`resolveTokenLogo`) gets HTTP 404 (not served) for the next minute!
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  tokenIconUrl: vi.fn(async () => null as string | null),
  resolveTokenLogo: vi.fn(async (_mint: string) => null as string | null),
  fetchImage: vi.fn(async (_url: string) => ({ body: Buffer.from([0x89, 0x50, 0x4e, 0x47]), type: "image/png" })),
}));

vi.mock("@/lib/feeds/collect", async (o) => ({ ...(await o<object>()), tokenIconUrl: mocks.tokenIconUrl }));
vi.mock("@/lib/token-logo", () => ({ resolveTokenLogo: mocks.resolveTokenLogo }));
vi.mock("@/lib/token-image", () => ({ fetchImage: mocks.fetchImage }));

import { GET, __resetIconsForTest } from "@/app/api/lean/token-icon/[mint]/route";

const reqFor = (mint: string, ip: string) => new NextRequest(`http://localhost/api/lean/token-icon/${mint}`, { headers: { "x-forwarded-for": ip } });

describe("aw2-20: Global SECOND_PER_MIN=10 lets 1 attacker exhaust 2nd icon source for all honest users in 10 requests", () => {
  beforeEach(() => { __resetIconsForTest(); vi.clearAllMocks(); });
  afterEach(() => __resetIconsForTest());

  it("control: without an attacker burning the global quota, an honest user gets the 2nd-source icon (200)", async () => {
    const honestMint = Keypair.generate().publicKey.toBase58();
    mocks.resolveTokenLogo.mockImplementation(async (m) => (m === honestMint ? "https://cdn.example/honest.png" : null));
    const res = await GET(reqFor(honestMint, "203.0.113.50"), { params: Promise.resolve({ mint: honestMint }) });
    expect(res.status).toBe(200);
  });

  it("repro: 1 attacker sends 10 nonexistent mints from 1 IP -> honest user on another IP gets 404 for a real 2nd-source token", async () => {
    const honestMint = Keypair.generate().publicKey.toBase58();
    mocks.resolveTokenLogo.mockImplementation(async (m) => (m === honestMint ? "https://cdn.example/honest.png" : null));

    // Attacker sends 10 random valid mints from 1 IP
    for (let i = 0; i < 10; i++) {
      const junk = Keypair.generate().publicKey.toBase58();
      await GET(reqFor(junk, "198.51.100.1"), { params: Promise.resolve({ mint: junk }) });
    }

    // Honest user on a completely different IP requests a real token icon on the 2nd source
    const res = await GET(reqFor(honestMint, "203.0.113.50"), { params: Promise.resolve({ mint: honestMint }) });
    expect(res.status).toBe(200);
  });
});
