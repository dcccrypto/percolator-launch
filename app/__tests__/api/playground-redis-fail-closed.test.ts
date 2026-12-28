// @vitest-environment node
/**
 * Port of launch #3626 (crediting #3384 by @Bayyan16): /enter handoff replay guard
 * must fail closed when PLAYGROUND_GATE_ENABLED=true and Redis is missing or down,
 * while preserving team/judge doors and gate-off local fallback.
 */
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import * as gate from "../fixtures/gate-playground-access.pr2732";

const postForm = (fields: Record<string, string>) =>
  new NextRequest("https://pg.test/enter", {
    method: "POST",
    body: new URLSearchParams(fields),
    headers: { "content-type": "application/x-www-form-urlencoded" },
  });

const state = vi.hoisted(() => ({
  failed: false,
  keys: new Set<string>(),
}));

vi.mock("@upstash/redis", () => ({
  Redis: class {
    async set(key: string) {
      if (state.failed) throw new Error("MOCK_REDIS_UNAVAILABLE");
      if (state.keys.has(key)) return null;
      state.keys.add(key);
      return "OK";
    }
  },
}));

const SECRET = "s".repeat(40);

async function enterHandoff(sub: string) {
  vi.resetModules();
  const { GET } = await import("@/app/enter/route");
  const token = gate.mintHandoff(sub, 10, SECRET);
  return GET(new NextRequest(`https://pg.test/enter?t=${encodeURIComponent(token)}`));
}

function accepted(res: Response) {
  return res.status === 303 && (res.headers.get("set-cookie") ?? "").startsWith("pg_access=");
}

describe("/enter Redis replay guard fail-closed (#3626 / #3384)", () => {
  beforeEach(() => {
    vi.resetModules();
    state.failed = false;
    state.keys.clear();
    vi.stubEnv("PLAYGROUND_ACCESS_SECRET", SECRET);
    vi.stubEnv("PLAYGROUND_GATE_ENABLED", "true");
    vi.stubEnv("PLAYGROUND_COHORT_CUTOFF", "1000");
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "https://mock-redis.example.invalid");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "synthetic-token");
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  it("denies handoff when gate is enabled and Redis errors", async () => {
    state.failed = true;
    const res = await enterHandoff("redis-error");
    expect(accepted(res)).toBe(false);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/locked");
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  it("denies handoff when gate is enabled and Redis env is missing", async () => {
    vi.stubEnv("UPSTASH_REDIS_REST_URL", "");
    vi.stubEnv("UPSTASH_REDIS_REST_TOKEN", "");
    const res = await enterHandoff("redis-missing");
    expect(accepted(res)).toBe(false);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/locked");
  });

  it("denies cross-instance replay during Redis outage", async () => {
    const token = gate.mintHandoff("cross-instance", 10, SECRET);
    state.failed = true;
    const req = () => new NextRequest(`https://pg.test/enter?t=${encodeURIComponent(token)}`);

    vi.resetModules();
    const first = await (await import("@/app/enter/route")).GET(req());
    vi.resetModules();
    const second = await (await import("@/app/enter/route")).GET(req());
    expect(accepted(first)).toBe(false);
    expect(accepted(second)).toBe(false);
  });

  it("permits healthy Redis handoff once and rejects replay", async () => {
    const token = gate.mintHandoff("healthy", 10, SECRET);
    const req = () => new NextRequest(`https://pg.test/enter?t=${encodeURIComponent(token)}`);
    vi.resetModules();
    const { GET } = await import("@/app/enter/route");
    expect(accepted(await GET(req()))).toBe(true);
    expect(accepted(await GET(req()))).toBe(false);
  });

  it("preserves memory fallback when gate is disabled", async () => {
    vi.stubEnv("PLAYGROUND_GATE_ENABLED", "false");
    state.failed = true;
    expect(accepted(await enterHandoff("gate-off"))).toBe(true);
  });

  it("keeps team bypass and judge door working during Redis outage", async () => {
    state.failed = true;
    const team = "t".repeat(40);
    const judge = "j".repeat(32);
    vi.stubEnv("PLAYGROUND_TEAM_BYPASS_SECRET", team);
    vi.stubEnv("PLAYGROUND_JUDGE_ACCESS_CODE", judge);
    vi.stubEnv("PLAYGROUND_JUDGE_ACCESS_UNTIL", "");

    vi.resetModules();
    const { POST } = await import("@/app/enter/route");
    expect(accepted(await POST(postForm({ team })))).toBe(true);
    expect(accepted(await POST(postForm({ judge })))).toBe(true);
  });
});
