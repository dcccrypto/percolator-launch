/** The first data of /create and of a market's page is asked for as soon as the page's answer is in, at the very address the <head> script then takes. Only a page that is opened: never one the router fetches ahead. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { bootScript } from "@/lib/engine/snapshot";

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); delete (window as unknown as { __LEAN_BOOT__?: unknown }).__LEAN_BOOT__; window.history.pushState({}, "", "/"); });

type Rule = { source: string; has?: unknown; headers: { key: string; value: string }[] };
const links = async (engine: string): Promise<Rule[]> => {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_PERCOLATOR_ENGINE", engine);
  const cfg = (await import("../../next.config")).default as { headers: () => Promise<Rule[]> };
  return (await cfg.headers()).filter((r) => r.headers.some((h) => h.key === "Link"));
};
const asked = (page: string) => {
  window.history.pushState({}, "", page);
  const get = vi.fn(async (_u: string) => new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", get);
  new Function(bootScript(undefined))();
  return get.mock.calls.map((c) => c[0]);
};
const SLAB = "54Zepkt7yby91JVB6kyyPswpvjt8FFQaEfpmfhwvHHqC";

describe("early asks", () => {
  it.each([["/create", "/create", 1], ["/stake", "/stake", 1], [`/trade/${SLAB}`, "/trade/:slab(", 2]])("%s: each preload is a fetch without credentials of others, for what the script asks, and nothing else", async (page, source, n) => {
    const rule = (await links("lean")).filter((r) => r.source.startsWith(source));
    expect(rule).toHaveLength(1);
    // opening the page only: a page the router fetches ahead must not ask
    expect(rule[0]!.has).toEqual([{ type: "header", key: "sec-fetch-dest", value: "document" }, { type: "header", key: "user-agent", value: ".*(Chrome|Firefox)/.*" }]);
    expect(rule[0]!.headers).toHaveLength(1);
    const files = rule[0]!.headers[0]!.value.split(", ").map((x) => /^<([^>]+)>; rel=preload; as=fetch; crossorigin=anonymous$/.exec(x)![1]!.replace(":slab", SLAB)), does = asked(page);
    expect(new Set(files).size).toBe(n); for (const x of files) expect(does.filter((u) => u === x)).toHaveLength(1);
  });
  // a `has` value is matched against the whole header, as Next does it
  it.each([
    ["Chrome on a desktop", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36", true],
    ["Chrome on Android", "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36", true],
    ["Firefox", "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0", true],
    ["Safari on an iPhone", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1", false],
    ["Chrome on an iPhone (WebKit)", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/141.0.0.0 Mobile/15E148 Safari/604.1", false],
    ["Firefox on an iPhone (WebKit)", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/143.0 Mobile/15E148 Safari/605.1.15", false],
  ])("the preload goes to an engine that hands it to the script's fetch: %s", async (_, agent, gets) => {
    for (const rule of await links("lean")) expect(new RegExp(`^${(rule.has as { key: string; value: string }[]).find((h) => h.key === "user-agent")!.value}$`).test(agent)).toBe(gets);
  });
  it("only an address of a market names one in the header", async () => {
    const source = (await links("lean")).find((r) => r.source.startsWith("/trade/"))!.source, part = new RegExp(`^${/\((.*)\)$/.exec(source)![1]}$`);
    expect(part.test(SLAB)).toBe(true);
    for (const x of ["sol", "a>;b", SLAB + "x".repeat(20)]) expect(part.test(x)).toBe(false);
  });
  it("none on a build of the older engine", async () => {
    expect(await links("")).toHaveLength(0);
  });
  it.each(["app/create/layout.tsx", "app/create/page.tsx", "app/trade/[slab]/layout.tsx", "app/trade/[slab]/page.tsx"])("%s carries no preload the router would act on from another page", (f) => {
    expect(readFileSync(path.resolve(__dirname, "../..", f), "utf8")).not.toMatch(/rel=.preload|\bpreload\(/);
  });
});
