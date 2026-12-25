// @vitest-environment node
/** the page may open the live price's address and no other; with none in the build the CSP is what it was */
import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "@/middleware";

afterEach(() => vi.unstubAllEnvs());
const connect = async (url: string | undefined) => { vi.stubEnv("LIVE_PRICE_WS_URL", url); const r = await middleware(new NextRequest("http://localhost/trade")); return /connect-src [^;]*/.exec(r.headers.get("content-security-policy") ?? "")![0]; };
it("exactly the configured address is added, and nothing without one", async () => {
  const none = await connect(undefined), set = await connect("wss://live.test/x"); expect(none).not.toContain("live.test");
  for (const bad of ["", "http://x.test", "wss://u:p@x.test"]) expect(await connect(bad)).toBe(none);
  expect(set.replace("wss://live.test https://live.test ", "")).toBe(none);
});
