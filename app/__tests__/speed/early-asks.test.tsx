/** The first data of /create and of a market's page is asked for as soon as the HTML is read, at the very address the <head> script then takes. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { Children, isValidElement, type ReactElement, type ReactNode } from "react";
import { bootScript } from "@/lib/engine/snapshot";
import { __setEngineForTest } from "@/lib/engine/config";
import CreateLayout from "@/app/create/layout";
import TradeSlabLayout from "@/app/trade/[slab]/layout";

afterEach(() => { vi.unstubAllGlobals(); __setEngineForTest(null); delete (window as unknown as { __LEAN_BOOT__?: unknown }).__LEAN_BOOT__; window.history.pushState({}, "", "/"); });

const preloads = (node: ReactNode): ReactElement<Record<string, unknown>>[] => Children.toArray(node).flatMap((c) => {
  if (!isValidElement<Record<string, unknown>>(c)) return [];
  return c.type === "link" && c.props.rel === "preload" ? [c] : preloads(c.props.children as ReactNode);
});
const asked = (path: string) => {
  window.history.pushState({}, "", path);
  const get = vi.fn(async (_u: string) => new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", get);
  new Function(bootScript(undefined))();
  return get.mock.calls.map((c) => c[0]);
};
const SLAB = "54Zepkt7yby91JVB6kyyPswpvjt8FFQaEfpmfhwvHHqC";
const layouts = {
  "/create": () => CreateLayout({ children: null }),
  [`/trade/${SLAB}`]: () => TradeSlabLayout({ children: null, params: Promise.resolve({ slab: SLAB }) }),
};

describe("preloads", () => {
  it.each(Object.keys(layouts))("%s: one, as a fetch without credentials of others, for what the script asks", async (path) => {
    __setEngineForTest("lean");
    const found = preloads(await layouts[path]!());
    expect(found).toHaveLength(1);
    expect(found[0]!.props).toMatchObject({ as: "fetch", crossOrigin: "anonymous" });
    expect(asked(path)).toContain(found[0]!.props.href);
  });
  it.each(Object.keys(layouts))("%s: none on a build of the older engine", async (path) => {
    __setEngineForTest("rust");
    expect(preloads(await layouts[path]!())).toHaveLength(0);
  });
});
