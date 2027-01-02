// @vitest-environment node
/** What somebody sees of a link to this site before they open it: the title, the words, the picture and the address, as Next itself makes them on the kind of deployment the public name points to (a Vercel preview). */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { Metadata } from "next";
vi.mock("next/font/local", () => ({ default: () => ({ variable: "" }) }));
const kept = vi.hoisted(() => ({ file: null as unknown }));
vi.mock("@/lib/engine/kept-server", async (orig) => ({ ...(await orig<object>()), readKept: vi.fn(async () => kept.file) }));

const WIF = "FafLNbvcYjJz8nd4JBpQKpBJK46JrvwMwhgAaeARS9Xg", NEW = "9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM", PREVIEW = "percolator-lean-devnet-l27h5bfg9-somebody.vercel.app", HOST = "https://devnet.percolator.trade";
const pages = { "/": () => import("@/app/layout"), "/trade": () => import("@/app/trade/layout"), "/markets": () => import("@/app/markets/layout"), "/create": () => import("@/app/create/layout"), "/stake": () => import("@/app/stake/layout") };
const market = async (slab: string): Promise<Metadata> => (await import("@/app/trade/[slab]/layout")).generateMetadata({ params: Promise.resolve({ slab }) });
/** what Next writes into the page: its own code, with the picture's file of the start page beside the words, as in the build */
async function tags(m: Metadata, base: URL): Promise<{ og: string[]; tw: string[]; url: string }> {
  const { resolveOpenGraph, resolveTwitter } = await import("next/dist/lib/metadata/resolvers/resolve-opengraph");
  const ctx = { trailingSlash: false, isStaticMetadataRouteFile: false } as never, path = Promise.resolve("/");
  const og = await resolveOpenGraph(m.openGraph as never, base as never, path, ctx, null) as unknown as { images?: { url: URL }[]; url?: URL | string }, tw = resolveTwitter(m.twitter as never, base as never, ctx, null) as unknown as { images?: { url: URL }[] };
  return { og: (og.images ?? []).map((i) => String(i.url)), tw: (tw.images ?? []).map((i) => String(i.url)), url: String(og.url) };
}
beforeEach(() => {
  vi.resetModules(); kept.file = { v: 1, at: 1, entries: {}, heads: { [WIF]: { n: "WIF · FafL", p: "$1" } } };
  vi.stubEnv("NEXT_PUBLIC_PERCOLATOR_ENGINE", "lean"); vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", "devnet"); vi.stubEnv("NEXT_PUBLIC_LEAN_SITE_URL", "");
  vi.stubEnv("VERCEL", "1"); vi.stubEnv("VERCEL_ENV", "preview"); vi.stubEnv("VERCEL_URL", PREVIEW); vi.stubEnv("VERCEL_BRANCH_URL", PREVIEW); vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("no network"); }));
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("the card of a shared link", () => {
  it.each(Object.keys(pages) as (keyof typeof pages)[])("%s: a picture and an address of this site, and the words that no real money is asked for", async (path) => {
    const root = (await pages["/"]()).metadata, m = (await pages[path]()).metadata, t = await tags(m, root.metadataBase as URL);
    expect(String(root.metadataBase)).toBe(`${HOST}/`);
    expect(t).toEqual({ og: [`${HOST}/opengraph-image`], tw: [`${HOST}/opengraph-image`], url: path === "/" ? HOST : `${HOST}${path}` });
    for (const d of [m.description, m.openGraph?.description, m.twitter?.description]) expect(d).toMatch(/devnet, test money/i);
    expect(JSON.stringify(m)).not.toMatch(/any Solana token|vercel\.app|https:\/\/percolator\.trade/);
  });
  it("a market: its token by name, and in the title itself that it is test money", async () => {
    const root = (await pages["/"]()).metadata, m = await market(WIF), t = await tags(m, root.metadataBase as URL);
    expect(m.title).toBe("WIF market (devnet, test money)"); expect(m.openGraph?.title).toBe("WIF market (devnet, test money) | Percolator"); expect(m.twitter?.title).toBe(m.openGraph?.title);
    expect(m.description).toBe("Trade WIF long or short with leverage on Percolator. Solana devnet, test money only."); expect((m.twitter as { card?: string }).card).toBe("summary_large_image");
    expect(t).toEqual({ og: [`${HOST}/opengraph-image`], tw: [`${HOST}/opengraph-image`], url: `${HOST}/trade/${WIF}` }); expect(JSON.stringify(m)).not.toMatch(/vercel\.app|https:\/\/percolator\.trade/);
    expect(fetch).not.toHaveBeenCalled(); // the file at hand names it: the page is not held up
  });
  it("a market launched a moment ago is not in the kept file: the site is asked for that one, and the answer is held for seconds only", async () => {
    const f = vi.fn(async (_u: string, _i?: RequestInit) => new Response(JSON.stringify({ v: 1, at: 1, head: { k: NEW, n: "BONK", p: "$1" } }))); vi.stubGlobal("fetch", f);
    expect((await market(NEW)).title).toBe("BONK market (devnet, test money)"); expect(f).toHaveBeenCalledTimes(1);
    expect(f.mock.calls[0]![0]).toBe(`${HOST}/api/lean/snapshot?head=${NEW}`); expect((f.mock.calls[0]![1] as { next?: { revalidate?: number } }).next?.revalidate).toBeLessThanOrEqual(30);
  });
  it("a name nobody knows, an answer about another market, or no answer: a plain title, never another market's", async () => {
    const plain = "A market for a Solana token (devnet, test money)";
    expect((await market(NEW)).title).toBe(plain);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ v: 1, at: 1, head: { k: WIF, n: "WIF", p: "$1" } })))); expect((await market(NEW)).title).toBe(plain);
    const f = vi.fn(); vi.stubGlobal("fetch", f); expect((await market("../../x?y")).title).toBe(plain); expect(f).not.toHaveBeenCalled(); // what is no address is asked nowhere
  });
  it("a token's name cannot turn the line round or fill it", async () => {
    const { titleName } = await import("@/lib/engine/market-title");
    expect(titleName({ n: "\u202eEVIL\u200b\n · 4x4x", p: "" })).toBe("EVIL"); expect(titleName({ n: "A".repeat(80), p: "" })).toHaveLength(24); expect(titleName({ n: "\u200b", p: "" })).toBeNull(); expect(titleName(undefined)).toBeNull();
  });
  it("a market that the site does not list gets no name in its title, wherever the answer comes from: a copy of a known token would read like the known one", async () => {
    const plain = "A market for a Solana token (devnet, test money)", { titleName } = await import("@/lib/engine/market-title"), { NOT_LISTED } = await import("@/lib/engine/snapshot");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ v: 1, at: 1, head: { k: NEW, n: "WIF", p: "", q: NOT_LISTED } })))); expect((await market(NEW)).title).toBe(plain);
    expect(titleName({ n: "WIF", p: "", q: NOT_LISTED })).toBeNull(); for (const q of ["Setting up", "Ended", "Closes only", undefined]) expect(titleName({ n: "WIF", p: "", ...(q ? { q } : {}) })).toBe("WIF");
  });
  it("another address can be given to a build; what is no web address is not taken", async () => {
    const { leanSite } = await import("@/lib/seo");
    expect(leanSite("https://percolator-test-build-new.vercel.app/x?y")).toBe("https://percolator-test-build-new.vercel.app"); for (const bad of ["", undefined, "devnet", "javascript:alert(1)"]) expect(leanSite(bad)).toBe(HOST);
  });
  it("on Mainnet nothing speaks of test money, and the older engine keeps its address, its words and its picture", async () => {
    vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", "mainnet"); vi.resetModules(); expect(JSON.stringify([await market(WIF), (await pages["/create"]()).metadata, (await pages["/"]()).metadata])).not.toMatch(/test money|devnet[,.]/i);
    vi.stubEnv("NEXT_PUBLIC_PERCOLATOR_ENGINE", ""); vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", "devnet"); vi.resetModules();
    const root = (await pages["/"]()).metadata, create = (await pages["/create"]()).metadata; expect(String(root.metadataBase)).toBe("https://percolator.trade/"); expect(create.title).toBe("Launch a Perpetual Market");
    expect((await tags(root, root.metadataBase as URL)).og).toEqual(["https://percolator.trade/opengraph-image"]); expect(create.openGraph).not.toHaveProperty("images"); expect(create.twitter).not.toHaveProperty("images");
  });
  it("the picture is a route and no picture FILE of Next: such a file wins over the words of the start page and brings the deployment's own address back", async () => {
    expect(readdirSync(join(process.cwd(), "app"), { recursive: true }).map(String).filter((f) => /(^|\/)(opengraph|twitter)-image\d?\.\w+$/.test(f))).toEqual([]);
    for (const r of [await import("@/app/opengraph-image/route"), await import("@/app/twitter-image/route")]) { const a = await r.GET(); expect(a.status).toBe(200); expect(a.headers.get("content-type")).toBe("image/png"); expect((await a.arrayBuffer()).byteLength).toBeGreaterThan(20_000); }
  });
});
