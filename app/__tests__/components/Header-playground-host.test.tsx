/**
 * The header has no Playground tab on any host: devnet is open, and the gate page
 * behind that tab is not linked from anywhere.
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ gateHost: true }));

vi.mock("next/link", () => ({
  default: ({ href, children, ...p }: { href: string; children: React.ReactNode }) => <a href={href} {...p}>{children}</a>,
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/" }));
vi.mock("next/dynamic", () => ({ default: () => () => <div data-testid="connect-button" /> }));
vi.mock("gsap", () => ({ default: { fromTo: vi.fn(), to: vi.fn(), set: vi.fn() } }));
vi.mock("@/hooks/usePrefersReducedMotion", () => ({ usePrefersReducedMotion: () => true }));
vi.mock("@/lib/config", () => ({ getConfig: () => ({ network: "mainnet" }), setNetwork: vi.fn() }));
vi.mock("@/lib/playground-hosts", () => ({
  isPlaygroundGateHost: () => h.gateHost,
}));

import { Header } from "@/components/layout/Header";

beforeEach(() => {
  h.gateHost = true;
});

describe("Header — no Playground tab", () => {
  it.each([true, false])("gate host = %s: no tab, on desktop or in the mobile menu", (gateHost) => {
    h.gateHost = gateHost;
    const { container } = render(<Header />);
    expect(screen.queryByRole("link", { name: /^playground$/i })).toBeNull();
    expect(container.innerHTML).not.toMatch(/playground/i);
  });
});
