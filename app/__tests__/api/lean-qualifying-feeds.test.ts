// @vitest-environment node
/** GET /api/lean/qualifying tells the look which tokens have a price feed, so that it goes on until enough without one are found; a list that can not be read is said as not known. */
import { beforeEach, expect, it, vi } from "vitest";
const s = vi.hoisted(() => ({ list: null as unknown, fed: undefined as ReadonlySet<string> | undefined }));
vi.mock("@/lib/feeds/tokens", () => ({ QUALIFY_KEPT: 12, qualifyingTokens: (...a: unknown[]) => { s.fed = a[4] as ReadonlySet<string> | undefined; return Promise.resolve([]); } }));
vi.mock("@/lib/feeds/list-json", () => ({ feedListJson: () => (s.list instanceof Error ? Promise.reject(s.list) : Promise.resolve(s.list)) }));
vi.mock("@/lib/feeds/registrar", () => ({ NOT_HERE: "no", readIds: () => ({}), readAdmin: () => ({}) }));
vi.mock("@/lib/server-rpc", () => ({ getServerConnection: () => ({}) }));
vi.mock("@/app/api/lean/faucet/core", () => ({ clusterAllowsFaucet: () => true, isDevnet: async () => true }));

beforeEach(() => { vi.resetModules(); s.fed = undefined; });
const ask = async () => (await import("@/app/api/lean/qualifying/route")).GET(undefined as never);

it("the mints of the feed list go to the look", async () => {
  s.list = { feeds: [{ mint: "A" }, { mint: "B" }] };
  expect((await ask()).status).toBe(200); expect([...s.fed!]).toEqual(["A", "B"]);
});
it("a list that fails or is still loading is not known, and the look still runs", async () => {
  for (const list of [new Error("away"), null]) { s.list = list; vi.resetModules(); expect((await ask()).status).toBe(200); expect(s.fed).toBeUndefined(); }
});
