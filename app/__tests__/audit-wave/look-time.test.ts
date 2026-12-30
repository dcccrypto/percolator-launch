/** A list that comes from a file of the page is as old as the reads in that file: known-names.ts goes by that time, not by the moment the file was opened */
import { expect, it, vi } from "vitest";

vi.mock("@/lib/engine/loader", async (o) => ({ ...(await o<object>()), createEngineAdapter: async () => ({}) }));
vi.mock("@/lib/engine/addons/loader", async (o) => ({ ...(await o<object>()), createAddonsContext: async () => ({ ctx: {}, caps: {} }) }));
vi.mock("@/lib/engine/addons/views/read", async (o) => ({ ...(await o<object>()), readMarketItems: async () => [{ address: { toBase58: () => "m" }, asset: "RAY", official: true, label: "RAY", unitExp: -6, readAt: Date.now() }] }));
import { lookAtFile } from "@/lib/engine/first-look";

it("the list of a file carries the time of the file's reads", async () => {
  const at = Date.now() - 45_000, l = await lookAtFile({ v: 1, at, entries: {} }, {}); expect(l!.items.map((x) => x.readAt)).toEqual([at]);
  const kept = await lookAtFile({ v: 1, at: at - 5_000, seenAt: at, entries: {} } as never, {}); expect(kept!.items[0]!.readAt).toBe(at); // this device's own time of it, where that is known
});
