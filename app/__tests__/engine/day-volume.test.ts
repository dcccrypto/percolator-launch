// @vitest-environment node
import { describe, expect, it } from "vitest";
import { dayVolume, readDayVolume } from "@/lib/engine/index/volume";

const NOW = Date.parse("2026-12-24T12:00:00Z"), h = (n: number) => new Date(NOW - n * 3_600_000).toISOString();
const t = (m: string, at: string, size = "2000000", price = 50) => ({ slab_address: m, created_at: at, size, price });

describe("24 h volume", () => {
  it("adds up USD per market, sells too, and leaves out trades older than a day", () => {
    expect(dayVolume([t("A", h(1)), t("A", h(2), "-1000000"), t("B", h(23)), t("A", h(25))], NOW)).toEqual({ A: 150, B: 100 });
  });
  it("no trades is a real zero; a full page that does not reach back a day is not known", () => {
    expect(dayVolume([], NOW)).toEqual({});
    expect(dayVolume([t("A", h(1)), t("A", h(2))], NOW, 2)).toBeNull();
    expect(dayVolume([t("A", h(1)), t("A", h(30))], NOW, 2)).toEqual({ A: 100 });
  });
  it("a trade that cannot be counted, a failed answer or no indexer: not known, never a smaller number", async () => {
    expect(dayVolume([t("A", h(1)), t("A", "?")], NOW)).toBeNull(); expect(dayVolume([t("A", h(1), "x")], NOW)).toEqual({ A: null }); expect(dayVolume({}, NOW)).toBeNull();
    expect(await readDayVolume(null)).toBeNull();
    expect(await readDayVolume("http://x", async () => new Response("", { status: 503 }))).toBeNull();
    const indexer = (health: unknown, code = 200) => async (u: RequestInfo | URL) => (String(u).endsWith("/health") ? Response.json(health, { status: code }) : Response.json({ trades: [] }));
    expect(await readDayVolume("http://x", indexer({ status: "ok", behind: false }))).toEqual({}); // a healthy indexer without trades: a real zero
    expect(await readDayVolume("http://x", indexer({ status: "stale" }, 503))).toBeNull();
    expect(await readDayVolume("http://x", indexer({ status: "ok", behind: true }))).toBeNull();
    expect(dayVolume([{ ...t("A", h(1)), price: null }], NOW)).toEqual({ A: null });
    expect(await readDayVolume("http://x", async () => { throw new Error("down"); })).toBeNull();
  });
});
