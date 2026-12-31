// @vitest-environment node
/**
 * Port of launch #3946: logo upload cooldown must survive a backwards wall-clock step
 * (not lock out authenticated uploads for the size of the step) and stay memory-bounded.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { Keypair } from "@solana/web3.js";

const mockUpload = vi.fn(async () => ({ error: null }));
const mockGetPublicUrl = vi.fn(() => ({ data: { publicUrl: "https://cdn.test/logo.png" } }));

vi.mock("@/lib/api-auth", () => ({
  requireAuth: () => true,
  UNAUTHORIZED: new Response("Unauthorized", { status: 401 }),
}));
// the market-logo route: an admin, on a market that is on record
vi.mock("@/lib/admin-secret", () => ({ checkAdminSecret: () => true }));
const markets = { select: () => markets, update: () => markets, eq: () => markets, single: async () => ({ data: { deployer: null }, error: null }), count: 1 };
vi.mock("@/lib/supabase", () => ({
  getServerNetwork: () => "devnet",
  getServiceClient: () => ({
    from: () => markets,
    storage: {
      from: () => ({
        upload: mockUpload,
        getPublicUrl: mockGetPublicUrl,
      }),
    },
  }),
}));

// Minimal valid 1x1 PNG magic header + IHDR bytes accepted by detectRasterImage
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

function makePost(mint: string) {
  const form = new FormData();
  form.append("logo", new File([PNG_BYTES], "logo.png", { type: "image/png" }));
  return new NextRequest(`http://localhost/api/tokens/${mint}/logo`, {
    method: "POST",
    body: form,
  });
}

describe("logo upload cooldown backwards clock step (#3946)", () => {
  const T0 = new Date("2026-11-18T12:00:00Z").getTime();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    vi.resetModules();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("enforces 30s cooldown normally, but does not lock out uploads after a backwards clock step", async () => {
    const { POST } = await import("@/app/api/tokens/[mint]/logo/route");
    const mint = Keypair.generate().publicKey.toBase58();

    const first = await POST(makePost(mint), { params: Promise.resolve({ mint }) });
    expect(first.status).toBe(200);

    // Immediate retry within 30s is still rate-limited
    vi.setSystemTime(T0 + 5_000);
    const tooSoon = await POST(makePost(mint), { params: Promise.resolve({ mint }) });
    expect(tooSoon.status).toBe(429);

    // Wall clock steps back 10 minutes: future stamp must not stall uploads
    vi.setSystemTime(T0 - 10 * 60_000);
    const afterStepBack = await POST(makePost(mint), { params: Promise.resolve({ mint }) });
    expect(afterStepBack.status).toBe(200);
  });

  it("the market logo upload: the same 30s, and no lock-out after a backwards clock step", async () => {
    const { POST } = await import("@/app/api/markets/[slab]/logo/route");
    const slab = Keypair.generate().publicKey.toBase58();
    const upload = async () => (await POST(makePost(slab), { params: Promise.resolve({ slab }) })).status;

    expect(await upload()).toBe(200);
    vi.setSystemTime(T0 + 5_000);
    expect(await upload()).toBe(429);
    vi.setSystemTime(T0 - 10 * 60_000);
    expect(await upload()).toBe(200);
  });

  it("createUploadCooldown bounds map size and fails closed on non-finite stamps", async () => {
    const { createUploadCooldown } = await import("@/lib/upload-cooldown");
    let now = T0;
    const c = createUploadCooldown(30_000, () => now, 10);
    for (let i = 0; i < 50; i++) c.record(`k${i}`);
    expect(c.size()).toBeLessThanOrEqual(10);
    now += 31_000;
    c.record("fresh");
    expect(c.size()).toBe(1);
    c.recordAt("bad", Number.NaN);
    expect(c.isLimited("bad")).toBe(true);
  });
});
