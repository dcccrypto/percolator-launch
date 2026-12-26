// @vitest-environment happy-dom
/** never-blank-1225: the server hands out files hours old now, so their age is taken from the server's clock: a device whose clock is slow must not read one as new */
import { afterEach, describe, expect, it, vi } from "vitest";
import { __resetSnapshotForTest, armSnapshot, bootFile, bootScript, snapshotUsable } from "@/lib/engine/snapshot";

const HOUR = 3_600_000;
/** the <head> script, run as the page runs it, against a server whose clock is `ahead` of this device's */
async function load(ageMs: number, ahead: number): Promise<void> {
  const server = Date.now() + ahead;
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ v: 1, at: server - ageMs, entries: {} }, { headers: { date: new Date(server).toUTCString() } })));
  new Function(bootScript(undefined))();
  armSnapshot(() => 0);
  await (window as unknown as { __LEAN_BOOT__: { snap: Promise<unknown> } }).__LEAN_BOOT__.snap;
  await new Promise((r) => setTimeout(r, 20));
}
afterEach(() => { __resetSnapshotForTest(); vi.unstubAllGlobals(); delete (window as unknown as Record<string, unknown>).__LEAN_BOOT__; });

describe("a device clock two hours slow", () => {
  it("a file one hour old does not answer the page's reads", async () => {
    await load(HOUR, 2 * HOUR);
    expect(await bootFile()).toBeNull();
    expect(snapshotUsable()).toBe(false);
  });
  it("control: a file ten seconds old does", async () => {
    await load(10_000, 2 * HOUR);
    expect(await bootFile()).not.toBeNull();
    expect(snapshotUsable()).toBe(true);
  });
});

it("the <head> script's request has a time limit: a connection that stalls does not hold the first reads for good", () => {
  const fetch = vi.fn((_url: string, _init?: RequestInit) => new Promise<Response>(() => {}));
  vi.stubGlobal("fetch", fetch);
  new Function(bootScript(undefined))();
  expect(fetch.mock.calls[0]![1]?.signal).toBeInstanceOf(AbortSignal);
});
