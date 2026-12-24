/** A page whose code is already here is drawn at once on a client navigation, without the placeholder; the page the document loaded at still hydrates it. */
import { act, render, screen } from "@testing-library/react";
import React from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";

let path = "/";
vi.mock("next/navigation", () => ({ usePathname: () => path }));
vi.mock("next/dynamic", () => ({ default: (_load: unknown, o: { loading?: () => React.ReactNode }) => () => <>{o.loading?.() ?? null}</> }));
vi.mock("@/components/lean/app/pages/LeanMarkets", () => ({ default: () => <p>markets page</p> }));
vi.mock("@/components/lean/app/pages/LeanTrade", () => ({ default: () => <p>trade page</p> }));
vi.mock("@/components/lean/app/pages/LeanEarn", () => ({ default: () => <p>earn page</p> }));
vi.mock("@/components/lean/app/pages/LeanCreate", () => ({ default: () => <p>create page</p> }));
vi.mock("@/components/lean/app/pages/LeanPortfolio", () => ({ default: () => <p>portfolio page</p> }));

describe("lean page wrappers", () => {
  let pages: typeof import("@/components/lean/app/pages");
  beforeAll(async () => {
    pages = await import("@/components/lean/app/pages");
    pages.warmPages();
    await act(() => new Promise((r) => setTimeout(r, 1_800)));
  });

  it("the entry page shows the placeholder path first", () => {
    path = "/";
    const { container, unmount } = render(<pages.LeanMarkets />);
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    unmount();
  });

  it("after a navigation the warmed page is there in the first render", () => {
    path = "/earn";
    render(<pages.LeanEarn />);
    expect(screen.getByText("earn page")).toBeTruthy();
  });
});
