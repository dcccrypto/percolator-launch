import { describe, it, expect } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "@/middleware";

describe("Idea #13: Open Redirect on canonical/redirect hosts via //evil.com pathname", () => {
  it("13a-repro: https://percolatorlaunch.com//evil.com/phish redirects to https://evil.com/phish", async () => {
    const req = new NextRequest("https://percolatorlaunch.com//evil.com/phish?x=1", {
      headers: { host: "percolatorlaunch.com" },
    });
    const res = await middleware(req);
    const loc = res.headers.get("location") ?? "";
    expect(res.status).toBe(301);
    // Expected: redirect must stay on percolator.trade, NEVER external evil.com!
    expect(new URL(loc).origin).toBe("https://percolator.trade");
  });

  it("13b-repro: https://percolator-playground.vercel.app//evil.com/phish redirects to https://evil.com/phish", async () => {
    const req = new NextRequest("https://percolator-playground.vercel.app//evil.com/phish", {
      headers: { host: "percolator-playground.vercel.app" },
    });
    const res = await middleware(req);
    const loc = res.headers.get("location") ?? "";
    expect(res.status).toBe(308);
    expect(new URL(loc).origin).toBe("https://play.percolator.trade");
  });

  it("13-control: normal path https://percolatorlaunch.com/trade redirects to https://percolator.trade/trade", async () => {
    const req = new NextRequest("https://percolatorlaunch.com/trade?ref=1", {
      headers: { host: "percolatorlaunch.com" },
    });
    const res = await middleware(req);
    const loc = res.headers.get("location") ?? "";
    expect(res.status).toBe(301);
    expect(loc).toBe("https://percolator.trade/trade?ref=1");
  });
});
