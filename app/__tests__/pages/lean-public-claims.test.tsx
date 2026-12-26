/** On the Lean engine the home page and the ticker claim nothing that is false for a market in the list: no single leverage number, no "insurance fund on every market". */
import { render } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ lean: true }));
vi.mock("@/lib/engine/config", async (orig) => ({ ...(await orig<object>()), isLeanEngine: () => h.lean }));
vi.mock("next/navigation", () => ({ usePathname: () => "/markets", useRouter: () => ({ push: vi.fn() }) }));

import { TickerBanner } from "@/components/layout/TickerBanner";

afterEach(() => { h.lean = true; vi.resetModules(); });
const home = async () => { vi.resetModules(); const { default: Home } = await import("@/app/page"); return renderToStaticMarkup(<Home />).replace(/<!-- -->/g, "").replace(/<[^>]+>/g, " "); };

describe("public claims on the Lean engine", () => {
  it("there is no ticker, so it claims nothing", () => {
    expect(render(<TickerBanner />).container.textContent).toBe("");
  });
  it("the older engine keeps its lines", () => {
    h.lean = false;
    expect(render(<TickerBanner />).container.textContent).toContain("insurance fund on every market.");
  });
  it("the home page gives no leverage number and does not offer a market for any token", async () => {
    expect(await home()).not.toMatch(/token that|any (Solana )?token/i);
    expect(await home()).toMatch(/a Solana token with a deep enough trading pool/); // launching has a condition, and the page says it
    expect(await home()).toMatch(/with leverage/);
    expect(await home()).not.toMatch(/\d+x leverage/);
  });
});
