// @vitest-environment node
/** an open devnet: the two pages of the waitlist lead to the home page, and an old invite link shows the home page */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "@/middleware";
import { __setEngineForTest } from "@/lib/engine/config";

const ask = (path: string, method = "GET") => middleware(new NextRequest(`https://devnet.percolator.trade${path}`, { method, headers: { host: "devnet.percolator.trade" } }));
const to = async (path: string, method?: string) => { const r = await ask(path, method); return [r.status, r.headers.get("location")]; };
const HOME = [303, "https://devnet.percolator.trade/"];

describe("the Lean devnet, open to everyone", () => {
  beforeEach(() => { __setEngineForTest("lean"); vi.stubEnv("PLAYGROUND_GATE_ENABLED", ""); });
  afterEach(() => { __setEngineForTest(null); vi.unstubAllEnvs(); });
  it.each(["/locked", "/enter", "/enter?t=abc.def", "/locked?from=old"])("%s leads to the home page", async (path) => { expect(await to(path)).toEqual(HOME); });
  it("a form sent to /enter arrives at the home page too", async () => { expect(await to("/enter", "POST")).toEqual(HOME); });
  it.each(["/", "/?team=x"])("%s is the home page itself", async (path) => { expect(await to(path)).toEqual([200, null]); });
  it("control: with the lock on, /locked stays where it is", async () => {
    vi.stubEnv("PLAYGROUND_GATE_ENABLED", "true");
    expect((await ask("/locked")).headers.get("location")).toBeNull();
  });
  it("control: the other engine is as before", async () => {
    __setEngineForTest("rust");
    expect((await ask("/locked")).headers.get("location")).toBeNull();
  });
});
