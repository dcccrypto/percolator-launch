// @vitest-environment node
/** Site-walk findings 7 and 8 (uiwalk-words-0126): page tags, the sitemap, /move. */
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules(); });
const lean = () => { vi.stubEnv("NEXT_PUBLIC_PERCOLATOR_ENGINE", "lean"); vi.resetModules(); };
type Meta = { title?: unknown; alternates?: { canonical?: unknown }; openGraph?: { title?: unknown; url?: unknown } };
/** the Lean app on devnet stands at an address of its own; percolator.trade sends its pages away */
const LEAN_SITE = "https://devnet.percolator.trade";
const own = (m: Meta, title: string, path: string, site = "https://percolator.trade") => {
  expect(m.title).toBe(title);
  expect(m.alternates?.canonical).toBe(path);
  expect(m.openGraph?.title).toBe(`${title} | Percolator`);
  expect(m.openGraph?.url).toBe(`${site}${path}`);
};

describe("7: each page has its own title, og:title and canonical", () => {
  it("/earn/risk on Lean is the risk page, not My markets", async () => {
    lean();
    own((await import("@/app/earn/risk/page")).metadata as Meta, "Risk disclosures", "/earn/risk", LEAN_SITE);
  });
  it("/analytics, /try, /faucet, /analytics/[slab]", async () => {
    own((await import("@/app/analytics/page") as { metadata?: Meta }).metadata ?? {}, "Analytics", "/analytics");
    own((await import("@/app/try/page")).metadata as Meta, "Try Percolator on devnet", "/try");
    own((await import("@/app/faucet/layout")).metadata as Meta, "Faucet — Test Funds", "/faucet");
    const slab = await import("@/app/analytics/[slab]/layout") as { generateMetadata?: (a: { params: Promise<{ slab: string }> }) => Promise<Meta> };
    own((await slab.generateMetadata?.({ params: Promise.resolve({ slab: "Abc" }) })) ?? {}, "Market Analytics", "/analytics/Abc");
  });
});

describe("8: sitemap and /move", () => {
  it("the Lean sitemap lists this deployment's markets, from its indexer", async () => {
    lean();
    vi.stubEnv("NEXT_PUBLIC_LEAN_INDEXER_URL", "https://idx.example");
    const f = vi.fn(async (u: string) => Response.json({ markets: [{ slab_address: u.startsWith("https://idx.example/") ? "LeanMarket" : "RustSlab" }] }));
    vi.stubGlobal("fetch", f);
    const urls = (await (await import("@/app/sitemap")).default()).map((r) => r.url);
    expect(urls).toContain(`${LEAN_SITE}/trade/LeanMarket`); expect(urls.join()).not.toContain("https://percolator.trade");
    expect(urls.join()).not.toContain("RustSlab");
  });
  it("the older engine's sitemap is as before", async () => {
    const f = vi.fn(async () => Response.json({ markets: [{ slab_address: "RustSlab" }] }));
    vi.stubGlobal("fetch", f);
    const urls = (await (await import("@/app/sitemap")).default()).map((r) => r.url);
    expect(urls).toContain("https://percolator.trade/trade/RustSlab");
  });
  it("/move with the flag off is a 404, with it on it passes through", async () => {
    const ask = async () => { vi.resetModules(); const { middleware } = await import("@/middleware"); return middleware(new NextRequest("https://play.percolator.trade/move")); };
    const off = await ask();
    expect(off.status).toBe(404);
    expect(off.headers.get("x-middleware-rewrite")).toContain("/move-not-here");
    expect(off.headers.get("content-security-policy")).toBeTruthy();
    vi.stubEnv("NEXT_PUBLIC_V21_MOVE", "1");
    vi.stubEnv("NEXT_PUBLIC_DEVNET_V21", "1");
    expect((await ask()).headers.get("x-middleware-next")).toBe("1");
  });
});
