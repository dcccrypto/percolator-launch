// @vitest-environment node
/** With NEXT_PUBLIC_PERCOLATOR_ENGINE unset the build config is what it was before the Lean engine: no Buffer alias, no ProvidePlugin. */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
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

describe("next.config webpack hook (next build --webpack)", () => {
  class ProvidePlugin { constructor(readonly defs: unknown) {} }
  const run = async (engine: string | undefined, isServer = false) => {
    const c = { plugins: [] as unknown[], resolve: { alias: {} as Record<string, unknown>, fallback: {} as Record<string, unknown> } };
    (await load(engine)).webpack!(c, { isServer, webpack: { ProvidePlugin } } as never);
    return c;
  };
  it("the Android wallet package has an address that is there, for the browser and for the server; only the browser gets our stand-in for its own name", async () => {
    for (const isServer of [false, true]) {
      const alias = (await run("lean", isServer)).resolve.alias;
      expect(existsSync(String(alias["android-wallet-package$"])), `server ${isServer}`).toBe(true);
      expect("@solana-mobile/wallet-adapter-mobile$" in alias).toBe(!isServer);
    }
  });
  it.each([["under the library that asks for it (npm)", "@solana/wallet-adapter-react/node_modules"], ["beside it", "."]])("the Android wallet package is found %s", async (_n, at) => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "layout-"))), lib = path.join(root, "node_modules", at, "@solana-mobile/wallet-adapter-mobile/lib/esm");
    mkdirSync(path.join(root, "node_modules/@solana/wallet-adapter-react"), { recursive: true }); mkdirSync(lib, { recursive: true }); writeFileSync(path.join(lib, "index.js"), "");
    const cwd = vi.spyOn(process, "cwd").mockReturnValue(root);
    try { expect((await run("lean", true)).resolve.alias["android-wallet-package$"]).toBe(path.join(lib, "index.js")); } finally { cwd.mockRestore(); rmSync(root, { recursive: true }); }
  });
  it("unset / rust / empty: no ProvidePlugin for Buffer on the client", async () => {
    for (const e of [undefined, "rust", ""]) expect((await run(e)).plugins, String(e)).toHaveLength(0);
  });
  it("lean: the client gets ProvidePlugin({Buffer: ['buffer','Buffer']}); the server build never does", async () => {
    const c = await run("lean");
    expect(c.plugins).toHaveLength(1);
    expect(c.plugins[0]).toBeInstanceOf(ProvidePlugin);
    expect((c.plugins[0] as ProvidePlugin).defs).toEqual({ Buffer: ["buffer", "Buffer"] });
    expect((await run("lean", true)).plugins).toHaveLength(0);
  });
});
