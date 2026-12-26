/**
 * For people who zoom and for people without a mouse: at 200 % on a 1440 x 960 screen Long and Short are in sight and the wheel over the chart moves the page; what the Tab key reaches is never
 * hidden under the line at the foot. LONGTAIL_MARKET = the market. No wallet and no money needed.
 */
import { test, expect, type Page } from "@playwright/test";
import path from "node:path";

const OUT = process.env.LEAN_E2E_OUT || "zoom-out", MARKET = process.env.LONGTAIL_MARKET || "", id = (page: Page, x: string) => page.getByTestId(x).first();

test.describe("200 % zoom", () => {
  test.use({ viewport: { width: 720, height: 480 }, deviceScaleFactor: 2 });
  test("the trade page", async ({ page }) => {
    await page.goto(`/trade/${MARKET}`); const long = id(page, "phone-long"), short = id(page, "phone-short"); await expect(long).toBeVisible({ timeout: 90_000 }); await page.waitForTimeout(4_000);
    await page.screenshot({ path: path.join(OUT, "zoom-200.png") });
    for (const b of [long, short]) await expect(b).toBeInViewport({ ratio: 1 }); // before anything is scrolled
    const chart = await page.locator("canvas, iframe").first().boundingBox(); expect(chart, "the chart").not.toBeNull(); const over = await page.evaluate(() => document.documentElement.scrollHeight - innerHeight);
    await page.mouse.move(chart!.x + chart!.width / 2, chart!.y + Math.min(chart!.height / 2, 100)); await page.mouse.wheel(0, 300); await page.waitForTimeout(500);
    const y = await page.evaluate(() => scrollY); if (over > 0) expect(y, "the wheel over the chart moves the page").toBeGreaterThan(0); console.log(`OK   200 % zoom: Long and Short in sight, the page is ${over} px higher than the window, the wheel over the chart moved it ${y} px`);
  });
});

for (const at of ["/markets", "/portfolio", "/create"]) test(`the Tab key on ${at}`, async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 700 }); await page.goto(at); await page.waitForTimeout(5_000); const hidden: string[] = []; let n = 0;
  for (; n < 120; n++) {
    await page.keyboard.press("Tab");
    const x = await page.evaluate(() => {
      const e = document.activeElement as HTMLElement | null; if (!e || e === document.body) return null; const r = e.getBoundingClientRect(), x = Math.min(Math.max(r.left + r.width / 2, 0), innerWidth - 1), y = r.bottom - 2;
      const top = r.height && y > 0 && y < innerHeight ? document.elementFromPoint(x, y) : null;
      return { name: `${e.tagName} ${(e.getAttribute("aria-label") ?? e.innerText ?? "").slice(0, 40)}`, off: r.height > 0 && r.height < innerHeight && (y >= innerHeight || (!!top && !e.contains(top) && !top.contains(e) && !!top.closest("footer"))) };
    });
    if (!x) break; if (x.off) hidden.push(x.name);
  }
  await page.screenshot({ path: path.join(OUT, `tab${at.replace(/\W/g, "-")}.png`) }); expect(hidden, "hidden while it has the focus").toEqual([]); console.log(`OK   ${at}: ${n} stops of the Tab key, none hidden under the foot`);
});
