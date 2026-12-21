import { describe, it, expect, afterEach } from "vitest";
import { selftestAllowed } from "@/lib/obs/selftest-gate";
import { GET } from "@/app/api/obs-selftest/route";

const req = (qs: string, token?: string) =>
  new Request(`http://localhost/api/obs-selftest?${qs}`, { headers: token ? { "x-obs-token": token } : {} });

afterEach(() => { delete process.env.OBS_SELFTEST_TOKEN; });

describe("selftestAllowed", () => {
  it("is closed without env token", () => {
    expect(selftestAllowed("x", undefined)).toBe(false);
    expect(selftestAllowed("", "")).toBe(false);
    expect(selftestAllowed(null, undefined)).toBe(false);
  });
  it("requires an exact match", () => {
    expect(selftestAllowed("a", "b")).toBe(false);
    expect(selftestAllowed(null, "b")).toBe(false);
    expect(selftestAllowed("b", "b")).toBe(true);
  });
});

describe("GET /api/obs-selftest", () => {
  it("404s when OBS_SELFTEST_TOKEN is unset, even with a header", async () => {
    expect((await GET(req("kind=throw", "anything"))).status).toBe(404);
  });
  it("404s on missing or wrong header", async () => {
    process.env.OBS_SELFTEST_TOKEN = "tok";
    expect((await GET(req("kind=throw"))).status).toBe(404);
    expect((await GET(req("kind=throw", "nope"))).status).toBe(404);
  });
  it("throws the marked error when allowed", async () => {
    process.env.OBS_SELFTEST_TOKEN = "tok";
    await expect(GET(req("kind=throw", "tok"))).rejects.toThrow(/^obs-selftest: injected server error /);
  });
  it("400s on unknown kind when allowed", async () => {
    process.env.OBS_SELFTEST_TOKEN = "tok";
    expect((await GET(req("kind=zzz", "tok"))).status).toBe(400);
  });
});
