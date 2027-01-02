/**
 * GH#1662: the music player lay over the figures of the trade page, first over the right column, then (moved to the left) over the position row.
 * On pages full of rows and buttons it does not float at all: it stands under the page, and is hidden on phones.
 */
import { readFileSync } from "fs";
import { join } from "path";
import { render } from "@testing-library/react";
import { createElement } from "react";
import { describe, expect, it, vi } from "vitest";

let at = "/";
vi.mock("next/navigation", () => ({ usePathname: () => at }));
vi.mock("gsap", () => ({ default: { fromTo: () => {} } }));
import { MusicPlayer } from "@/components/ui/MusicPlayer";
const cls = (path: string) => { at = path; const r = render(createElement(MusicPlayer)), c = (r.container.firstElementChild as HTMLElement).className.split(" "); r.unmount(); return c; };

describe("GH#1662: the music player covers nothing", () => {
  it.each(["/trade", "/trade/BTC-PERP", "/portfolio", "/markets", "/create", "/analytics/x"])("%s: under the page from lg, hidden below", (p) => {
    const c = cls(p); expect(c).not.toContain("fixed"); expect(c).toEqual(expect.arrayContaining(["hidden", "lg:block"]));
  });
  it("floats elsewhere, also on a page whose name only starts the same", () => { for (const p of ["/", "/trader", "/stake"]) expect(cls(p)).toContain("fixed"); });
  it("comes after the page in the layout, so under it", () => { const s = readFileSync(join(__dirname, "../../app/layout.tsx"), "utf8"); expect(s.indexOf("<MusicPlayer />")).toBeGreaterThan(s.indexOf("<main")); });
});
