// @vitest-environment node
/** What /create's frame offers before the market list is there: only tokens that this look's reading of the price feeds has none for. A row carried over from an earlier look is judged again. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const s = vi.hoisted(() => ({ look: null as null | (() => Promise<unknown>), list: null as unknown }));
vi.mock("@/lib/feeds/tokens", () => ({ QUALIFY_KEPT: 12, qualifyingTokens: () => s.look!() }));
vi.mock("@/lib/feeds/list-json", () => ({ feedListJson: () => (s.list instanceof Error ? Promise.reject(s.list) : Promise.resolve(s.list)) }));
vi.mock("@/lib/feeds/early", () => ({ earlyTokens: (rows: { mint: string }[]) => rows.map((x) => ({ m: x.mint })) }));
vi.mock("@/lib/feeds/registrar", () => ({ NOT_HERE: "no", readIds: () => ({}), readAdmin: () => ({}) }));
vi.mock("@/lib/server-rpc", () => ({ getServerConnection: () => ({}) }));
vi.mock("@/app/api/lean/faucet/core", () => ({ clusterAllowsFaucet: () => true, isDevnet: async () => true }));
let GET: () => Promise<Response>;
beforeEach(async () => { vi.useFakeTimers(); vi.resetModules(); vi.spyOn(console, "error").mockImplementation(() => {}); s.list = { feeds: [] }; GET = (await import("@/app/api/lean/qualifying/route")).GET as never; });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
const early = async () => (((await (await GET()).json()) as { early?: { m: string }[] }).early ?? []).map((x) => x.m);
const part = (rows: object[], unchecked: string[]) => Object.defineProperties(rows, { partial: { value: true }, unchecked: { value: unchecked } });
const first = async () => { s.look = async () => [{ mint: "A" }, { mint: "B" }]; expect(await early()).toEqual(["A", "B"]); await vi.advanceTimersByTimeAsync(11 * 60_000); };

it("a token that got a feed and could not be checked again is not offered early", async () => {
  await first(); s.list = { feeds: [{ mint: "A" }] }; s.look = async () => part([{ mint: "B" }], ["A"]);
  expect(await early()).toEqual(["B"]);
});
it("a look that fails as a whole still leaves out the token that got a feed", async () => {
  await first(); s.list = { feeds: [{ mint: "A" }] }; s.look = async () => { throw new Error("away"); };
  expect(await early()).toEqual(["B"]);
});
it("feeds that can not be read: nothing is offered early, the carried rows included", async () => {
  await first(); s.list = new Error("away"); s.look = async () => part([{ mint: "B" }], ["A"]);
  expect(await early()).toEqual([]);
});
