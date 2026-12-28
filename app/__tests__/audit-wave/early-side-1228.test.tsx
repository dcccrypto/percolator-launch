// @vitest-environment happy-dom
/** Short pressed on the first picture of a market, before the page's code is there: the choice of that market, and of no other one */
import { afterEach, expect, it } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { useSide } from "@/components/lean/app/trade/side";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";

const at = (id: string | null) => `/trade/${id ?? "A"}`;
const boot = (side?: string, id = "A") => { (window as unknown as { __LEAN_BOOT__?: unknown }).__LEAN_BOOT__ = side ? { side, sideAt: at(id) } : undefined; };
const page = (id: string | null) => renderHook((p: { id: string | null; path?: string }) => useSide(p.id, p.path ?? at(p.id))[0], { initialProps: { id } as { id: string | null; path?: string } });
afterEach(() => { cleanup(); __forgetTypedForTest(); boot(); });

it("it holds while the market is not known yet, becomes the choice there, and the next market stands on Long", () => {
  boot("short"); const p = page(null); expect(p.result.current).toBe("short"); p.rerender({ id: "A" }); expect(p.result.current).toBe("short");
  p.rerender({ id: "B" }); expect(p.result.current).toBe("long"); p.rerender({ id: "A" }); expect(p.result.current).toBe("short");
});
it("the page left and opened again on another market: Long", () => { boot("short"); page("A").unmount(); expect(page("B").result.current).toBe("long"); });
it("nothing pressed: Long", () => { boot(); expect(page("A").result.current).toBe("long"); });
it("pressed on the first picture when the market was known already: taken there, and the page's own press is the later word", () => {
  const both = renderHook((p: { id: string }) => useSide(p.id, at(p.id)), { initialProps: { id: "A" } }), side = () => both.result.current[0];
  boot("short"); both.rerender({ id: "A" }); expect(side()).toBe("short");
  boot("short"); act(() => both.result.current[1]("long")); expect(side()).toBe("long"); both.rerender({ id: "B" }); expect(side()).toBe("long");
});
it("pressed on the first picture of a market that is known, and straight on to the next one: it stays behind", () => {
  boot(); const p = page("A"); boot("short"); p.rerender({ id: "A" }); expect(p.result.current).toBe("short"); p.rerender({ id: "B" }); expect(p.result.current).toBe("long"); p.rerender({ id: "A" }); expect(p.result.current).toBe("short");
});
it("pressed on the loading frame of a market that is not known, then back: the market before keeps its own side", () => {
  const p = renderHook((q: { id: string | null; path: string }) => useSide(q.id, q.path), { initialProps: { id: "A" as string | null, path: at("A") } }), side = () => p.result.current[0];
  act(() => p.result.current[1]("long")); p.rerender({ id: null, path: at("C") }); boot("short", "C"); p.rerender({ id: null, path: at("C") }); expect(side()).toBe("short");
  p.rerender({ id: "A", path: at("A") }); expect(side()).toBe("long"); p.rerender({ id: null, path: at("C") }); expect(side()).toBe("long");
});
