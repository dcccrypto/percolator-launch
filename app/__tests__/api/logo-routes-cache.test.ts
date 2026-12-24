import { describe, expect, it, vi } from "vitest";

const MINT = "So11111111111111111111111111111111111111112";
let files: unknown[] = [];
let boom = false;
vi.mock("@/lib/supabase", () => ({
  getServiceClient: () => ({
    storage: {
      from: () => ({
        getPublicUrl: (p: string) => ({ data: { publicUrl: `https://cdn.example/${p}` } }),
        list: async () => {
          if (boom) throw new Error("storage down");
          return { data: files };
        },
      }),
    },
  }),
}));

import { GET } from "@/app/api/tokens/[mint]/logo/route";

const call = (mint: string) => GET(new Request("http://x") as never, { params: Promise.resolve({ mint }) });

describe("GET /api/tokens/[mint]/logo caching", () => {
  it("found logo: CDN-cacheable", async () => {
    files = [{ name: "x" }];
    boom = false;
    const res = await call(MINT);
    expect(res.status).toBe(200);
    expect((await res.json()).logo_url).toContain("token-logos/");
    expect(res.headers.get("cache-control")).toBe("public, s-maxage=30, stale-while-revalidate=300");
  });
  it("no logo: cacheable too (stops repeat storage lists for unknown mints)", async () => {
    files = [];
    const res = await call(MINT);
    expect((await res.json()).logo_url).toBeNull();
    expect(res.headers.get("cache-control")).toContain("s-maxage=30");
  });
  it("storage error and bad mint are never cached", async () => {
    boom = true;
    const err = await call(MINT);
    expect(err.headers.get("cache-control") ?? "").not.toContain("s-maxage");
    const bad = await call("not-a-mint");
    expect(bad.status).toBe(400);
    expect(bad.headers.get("cache-control") ?? "").not.toContain("s-maxage");
  });
});
