// @vitest-environment node
/** With NEXT_PUBLIC_PERCOLATOR_ENGINE unset the build config is what it was before the Lean engine: no Buffer alias, no ProvidePlugin. */
import { describe, it, expect, vi, beforeEach } from "vitest";

const load = async (engine: string | undefined) => {
  vi.resetModules();
  if (engine === undefined) delete process.env.NEXT_PUBLIC_PERCOLATOR_ENGINE; else process.env.NEXT_PUBLIC_PERCOLATOR_ENGINE = engine;
  return (await import("../../next.config")).default as { turbopack?: { resolveAlias?: Record<string, unknown> }; webpack?: (c: { plugins: unknown[]; resolve: { alias?: Record<string, unknown>; fallback?: Record<string, unknown> } }, o: unknown) => unknown };
};
beforeEach(() => { delete process.env.NEXT_PUBLIC_PERCOLATOR_ENGINE; });

describe("next.config Buffer polyfill routing", () => {
  it("unset / rust: no Buffer alias", async () => {
    for (const e of [undefined, "rust", ""]) expect((await load(e)).turbopack?.resolveAlias).not.toHaveProperty("next/dist/compiled/buffer");
  });
  it("lean: aliased to the buffer package", async () => {
    expect((await load("lean")).turbopack?.resolveAlias).toHaveProperty("next/dist/compiled/buffer", "buffer");
  });
});
