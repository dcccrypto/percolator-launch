/** Site-walk findings 3, 4, 5, 9, 10, 13, 16 (uiwalk-words-0126): the frame around the pages. */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ lean: false, at: "/" }));
vi.mock("@/lib/engine/config", async (orig) => ({
  ...(await orig<object>()),
  isLeanEngine: () => h.lean,
  leanDeploymentInline: () => undefined,
  leanDeploymentUrl: () => "/lean-deployment.json",
}));
vi.mock("next/navigation", () => ({ usePathname: () => h.at, useRouter: () => ({ push: vi.fn() }) }));
vi.mock("next/link", () => ({ default: ({ href, children, ...p }: { href: string; children?: React.ReactNode }) => <a href={href} {...p}>{children}</a> }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("gsap", () => ({ default: { fromTo: vi.fn(), to: vi.fn(), set: vi.fn() } }));
vi.mock("@/hooks/usePrefersReducedMotion", () => ({ usePrefersReducedMotion: () => true }));
vi.mock("@sentry/nextjs", () => ({ captureException: vi.fn() }));
vi.mock("@/lib/obs/client-error-browser", () => ({ reportClientError: vi.fn() }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanApp: () => ({ adapter: {}, info: { programs: {}, cluster: "devnet", quoteDecimals: 6, quoteMint: { toBase58: () => "Mint" } }, error: null }) }));

import { TickerBanner } from "@/components/layout/TickerBanner";
import { Header } from "@/components/layout/Header";
import { MobileBottomNav } from "@/components/layout/MobileBottomNav";
import { NavDropdown } from "@/components/layout/NavDropdown";
import ErrorPage from "@/app/error";
import GlobalError from "@/app/global-error";
import LeanDevelopers from "@/components/lean/app/pages/LeanDevelopers";

afterEach(() => { h.lean = false; h.at = "/"; vi.unstubAllGlobals(); });

describe("3: a devnet build is devnet from the server's first render", () => {
  it("the ticker", () => {
    const s = renderToStaticMarkup(<TickerBanner />);
    expect(s).toContain("devnet — not real money.");
    expect(s).not.toContain("trade anything. permissionlessly.");
  });
  it("the header: DEVNET pill and Faucet link", () => {
    const s = renderToStaticMarkup(<Header />);
    expect(s).toMatch(/>devnet<\/span>/);
    expect(s).toContain('href="/faucet"');
  });
});

describe("4: no moving text bar on the Lean build", () => {
  it("renders nothing on Lean, the bar otherwise", () => {
    h.lean = true;
    expect(render(<TickerBanner />).container.innerHTML).toBe("");
    h.lean = false;
    expect(render(<TickerBanner />).container.querySelector(".ticker-banner")).not.toBeNull();
  });
});

describe("5: /developers lists what the manifest names", () => {
  it("every program, release set first, superseded ids left out, nothing added, no fixed width", async () => {
    const names = ["percolator", "oracle_adapter", "reward_module", "insurance_module", "propamm", "feed_relay", "launcher", "risk_controller", "position_custody", "buffer_tranche", "push_feed"];
    const programs = Object.fromEntries([...names, "risk_controller_legacy", "risk_controller_v8c"].reverse().map((n) => [n, { id: `id-${n}` }]));
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ programs, release: { set: names.slice(0, 10) } }))));
    const r = render(<LeanDevelopers />);
    await screen.findByText("id-push_feed");
    expect(screen.getAllByTestId("lean-dev-program").map((e) => e.getAttribute("data-name"))).toEqual(names);
    expect(r.container.querySelector("table")!.className).not.toContain("min-w-");
  });
});

describe("9: Community dropdown", () => {
  const items = [{ href: "/leaderboard", label: "Leaderboard" }];
  it("Escape hands focus back to its button", () => {
    render(<NavDropdown label="Community" items={items} />);
    const trigger = screen.getByRole("button", { name: /Community/ });
    fireEvent.click(trigger);
    const item = screen.getByRole("menuitem", { name: "Leaderboard" });
    act(() => item.focus());
    fireEvent.keyDown(item, { key: "Escape" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(trigger);
    expect(item.className).toContain("focus-visible:ring-2");
  });
  it("closes on a route change", () => {
    const r = render(<NavDropdown label="Community" items={items} />);
    fireEvent.click(screen.getByRole("button", { name: /Community/ }));
    h.at = "/analytics";
    r.rerender(createElement(NavDropdown, { label: "Community", items }));
    expect(screen.getByRole("button", { name: /Community/ }).getAttribute("aria-expanded")).toBe("false");
  });
});

describe("10: /trader is not /trade", () => {
  const current = (c: HTMLElement) => Array.from(c.querySelectorAll('[aria-current="page"]')).map((e) => e.getAttribute("href"));
  it("no tab is lit on a trader page; the trade page still lights its own", () => {
    h.at = "/trader/abc";
    for (const el of [<Header key="h" />, <MobileBottomNav key="m" />]) { const r = render(el); expect(current(r.container)).toEqual([]); r.unmount(); }
    h.at = "/trade/abc";
    expect(current(render(<Header />).container)).toEqual(["/markets"]);
    expect(current(render(<MobileBottomNav />).container)).toContain("/trade");
  });
});

describe("13: the phone menu shows its links when opened", () => {
  it("Menu group is open, Community closed", () => {
    render(<Header />);
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    const menu = within(screen.getByRole("navigation", { name: "Mobile navigation", hidden: true }));
    expect(menu.getByRole("button", { name: "Menu", hidden: true }).getAttribute("aria-expanded")).toBe("true");
    expect(menu.getByRole("button", { name: "Community", hidden: true }).getAttribute("aria-expanded")).toBe("false");
  });
});

describe("16: error pages show no raw error text", () => {
  const error = Object.assign(new Error("TypeError: x.toBase58 is not a function"), { digest: "d1" });
  it("route error", () => {
    const s = renderToStaticMarkup(<ErrorPage error={error} reset={() => {}} />);
    expect(s).not.toContain("toBase58");
    expect(s).toContain("check your portfolio");
  });
  it("global error: also English, dark, with a way home", () => {
    const s = renderToStaticMarkup(<GlobalError error={error} reset={() => {}} />);
    expect(s).not.toContain("toBase58");
    expect(s).toContain('<html lang="en">');
    expect(s).toContain('href="/"');
    expect(s).toContain("background:#0a0a0f");
  });
});
