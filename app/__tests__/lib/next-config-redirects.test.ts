// @vitest-environment node
/** ui-polish-1223: links people type (/docs, /risk, /liquidations) answer with a redirect to the page that has the content, not a 404. */
import { describe, it, expect } from "vitest";
import nextConfig from "../../next.config";

describe("next.config redirects", () => {
  it("sends /docs, /risk and /liquidations to the pages that exist", async () => {
    const rules = await (nextConfig as { redirects: () => Promise<{ source: string; destination: string; permanent: boolean }[]> }).redirects();
    const to = (s: string) => rules.find((r) => r.source === s);
    expect(to("/docs")?.destination).toBe("/developers");
    expect(to("/risk")?.destination).toBe("/earn/risk");
    expect(to("/liquidations")?.destination).toBe("/analytics");
    expect(["/docs", "/risk", "/liquidations"].every((s) => to(s)?.permanent === false)).toBe(true);
  });
});
