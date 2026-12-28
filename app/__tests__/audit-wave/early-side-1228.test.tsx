// @vitest-environment happy-dom
/** Short pressed on the first picture of a market, before the page's code is there: the choice of that market, and of no other one */
import { afterEach, expect, it } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import { useSide } from "@/components/lean/app/trade/side";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";

const boot = (side?: string) => { (window as unknown as { __LEAN_BOOT__?: unknown }).__LEAN_BOOT__ = side ? { side } : undefined; };
const page = (id: string | null) => renderHook((p: { id: string | null }) => useSide(p.id)[0], { initialProps: { id } });
afterEach(() => { cleanup(); __forgetTypedForTest(); boot(); });

it("it holds while the market is not known yet, becomes the choice there, and the next market stands on Long", () => {
  boot("short"); const p = page(null); expect(p.result.current).toBe("short"); p.rerender({ id: "A" }); expect(p.result.current).toBe("short");
  p.rerender({ id: "B" }); expect(p.result.current).toBe("long"); p.rerender({ id: "A" }); expect(p.result.current).toBe("short");
});
it("the page left and opened again on another market: Long", () => { boot("short"); page("A").unmount(); expect(page("B").result.current).toBe("long"); });
it("nothing pressed: Long", () => { boot(); expect(page("A").result.current).toBe("long"); });
