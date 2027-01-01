// @vitest-environment node
/** A browser build without a Sentry DSN does not carry Sentry's library: Sentry is never started there. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import * as off from "@/lib/obs/sentry-off";

const APP = path.resolve(__dirname, "../..");
type Alias = Record<string, unknown>;
const aliases = async (env: Record<string, string>): Promise<Alias> => {
  vi.resetModules();
  vi.stubEnv("NEXT_PUBLIC_PERCOLATOR_ENGINE", ""); vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "");
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
  return ((await import("../../next.config")).default as { turbopack: { resolveAlias: Alias } }).turbopack.resolveAlias;
};
afterEach(() => vi.unstubAllEnvs());

describe("next.config: the browser's Sentry", () => {
  it("no DSN: the browser gets the stand-in, the server its own", async () => {
    expect((await aliases({ NEXT_PUBLIC_PERCOLATOR_ENGINE: "lean" }))["@sentry/nextjs"]).toEqual({ browser: "./lib/obs/sentry-off.ts" });
  });
  it("a DSN: the library, as before", async () => {
    expect(await aliases({ NEXT_PUBLIC_PERCOLATOR_ENGINE: "lean", NEXT_PUBLIC_SENTRY_DSN: "https://ab12@o1.ingest.sentry.io/2" })).not.toHaveProperty("@sentry/nextjs");
  });
  it("the older engine: as before", async () => {
    expect(await aliases({})).not.toHaveProperty("@sentry/nextjs");
  });
  it("the stand-in has every call the app's browser code makes", () => {
    const files = (dir: string): string[] => readdirSync(path.join(APP, dir), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${dir}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : []));
    const browser = [...["app", "components", "hooks", "lib"].flatMap(files), "instrumentation-client.ts"].filter((f) => !f.startsWith("app/api/"))
      .map((f) => [f, readFileSync(path.join(APP, f), "utf8")] as const).filter(([, s]) => /from "@sentry\/nextjs"/.test(s));
    expect(browser.length).toBeGreaterThan(3);
    // one shape of import, so that every call is seen below; lib/obs/sentry-server.ts and the like run on the server
    const server = new Set(["lib/obs/sentry-server.ts", "lib/upstash-rate-limit.ts", "lib/market-registry.ts", "lib/v22/market-tails.ts"]);
    for (const [f, s] of browser.filter(([f]) => !server.has(f))) {
      expect(s, f).toMatch(/import \* as Sentry from "@sentry\/nextjs"/);
      for (const m of s.matchAll(/\bSentry\.(\w+)/g)) if (m[1] !== "io") expect(Object.keys(off), `${f}: Sentry.${m[1]}`).toContain(m[1]);
    }
  });
});
