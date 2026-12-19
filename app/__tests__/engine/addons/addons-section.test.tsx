// @vitest-environment happy-dom
/**
 * The add-on section never hides where an add-on's security review stands: a beta banner, and a review line above every panel, from
 * lib/engine/addons/review-status.ts. Panels are stubbed (their journeys are separate); only the section's own logic is under test.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { addonCapabilities } from "@/lib/engine/addons/deployment";
import { ADDON_REVIEWS, clearedForRealFunds, notPlainlyPassed, reviewFor } from "@/lib/engine/addons/review-status";

vi.mock("@/components/lean/addons/CreateMarketPanel", () => ({ CreateMarketPanel: () => <div data-testid="stub-create" /> }));
vi.mock("@/components/lean/addons/EarnTranchePanel", () => ({ EarnTranchePanel: () => <div data-testid="stub-earn" /> }));
vi.mock("@/components/lean/addons/StakePanel", () => ({ StakePanel: () => <div data-testid="stub-stake" /> }));
vi.mock("@/components/lean/addons/PositionNftPanel", () => ({ PositionNftPanel: () => <div data-testid="stub-custody" /> }));
vi.mock("@/components/lean/addons/BufferTranchePanel", () => ({ BufferTranchePanel: () => <div data-testid="stub-buffer" /> }));
vi.mock("@/components/lean/addons/MarketLimitsPanel", () => ({ MarketLimitsPanel: () => <div data-testid="stub-limits" /> }));
import { AddonsSection } from "@/components/lean/addons/AddonsSection";

const pk = (n: number) => ({ toBase58: () => `k${n}`, equals: () => false }) as never;
const full = { launcher: { program: pk(1), cfg: pk(2) }, feedRelay: pk(3), tranches: [{ program: pk(4), cfg: pk(5) }], custody: { program: pk(6) }, risk: { program: pk(7) }, bufferTranche: { program: pk(8) }, longTailVault: { program: pk(9) } };

describe("AddonsSection review status", () => {
  it("every add-on the section can show has a review entry, and nothing is cleared for real funds", () => {
    for (const a of ["launcher", "earn", "stake", "custody", "funding", "limits", "bufferTranche", "ltv"]) expect(reviewFor(a), a).toBeDefined();
    expect(clearedForRealFunds()).toBe(false);
    expect(ADDON_REVIEWS.filter((r) => r.state === "not-passed").map((r) => r.addon).sort()).toEqual(["funding", "launcher", "limits", "ltv"]);
    // Earn: lean-earn-r8 plain PASS; Custody: lean-custody-r13 FAIL 7.2 / 3-of-3 would ship, accepted for the beta, never shown as passed
    expect(reviewFor("earn")?.state).toBe("passed");
    expect(reviewFor("custody")?.state).toBe("beta-accepted");
    expect(reviewFor("bufferTranche")?.state).toBe("beta-accepted");
    expect(notPlainlyPassed().map((r) => r.addon).sort()).toEqual(["bufferTranche", "custody", "funding", "launcher", "limits", "ltv"]);
  });
  it("shows the beta banner (count from the table) and a review line above every mounted panel", () => {
    render(<AddonsSection ctx={{} as AddonsContext} caps={addonCapabilities(full as never)} />);
    expect(screen.getByTestId("lean-addons-beta")).toHaveTextContent("6 of 8 have not passed their security review yet");
    for (const id of ["limits", "launcher", "earn", "stake", "custody", "bufferTranche", "ltv"]) expect(screen.getByTestId(`lean-review-${id}`)).toBeInTheDocument();
    expect(screen.getByTestId("lean-review-launcher")).toHaveAttribute("data-state", "not-passed");
    expect(screen.getByTestId("lean-review-stake")).toHaveAttribute("data-state", "no-custom-program");
    expect(screen.getByTestId("lean-review-earn")).toHaveAttribute("data-state", "passed");
    expect(screen.getByTestId("lean-review-custody")).toHaveAttribute("data-state", "beta-accepted");
    expect(screen.getByTestId("lean-review-custody")).toHaveTextContent("accepted for the beta");
  });
  it("buffer deposits mount only when the manifest has the program; the long-tail vault is only ever a 'not available' note", () => {
    const { unmount } = render(<AddonsSection ctx={{} as AddonsContext} caps={addonCapabilities(full as never)} />);
    expect(screen.getByTestId("stub-buffer")).toBeInTheDocument();
    expect(screen.getByTestId("deferred-ltv")).toHaveTextContent("Not available");
    expect(screen.getByTestId("lean-addon-ltv").querySelectorAll("button,input")).toHaveLength(0);
    unmount();
    render(<AddonsSection ctx={{} as AddonsContext} caps={addonCapabilities({ custody: { program: pk(6) } } as never)} />);
    expect(screen.queryByTestId("stub-buffer")).toBeNull();
    expect(screen.queryByTestId("deferred-ltv")).toBeNull();
  });
  it("renders only the panels of add-ons in the manifest", () => {
    render(<AddonsSection ctx={{} as AddonsContext} caps={addonCapabilities({ custody: { program: pk(6) } } as never)} />);
    expect(screen.getByTestId("stub-custody")).toBeInTheDocument();
    for (const id of ["stub-create", "stub-earn", "stub-limits"]) expect(screen.queryByTestId(id)).toBeNull();
  });
});
