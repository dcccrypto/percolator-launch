// @vitest-environment happy-dom
/** The start page says what a creator gets, and in the same sentence and size what it can cost. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
vi.mock("next/image", () => ({ default: () => null }));
vi.mock("@/components/lean/app/pages", () => ({ LeanHomeMarkets: () => null }));
import { LeanHome } from "@/components/lean/app/pages/LeanHome";

afterEach(cleanup);
describe("home", () => {
  it("under 'Launch a market': a share of the fees, and the vault that can be lost", () => {
    render(<LeanHome />);
    const line = screen.getByTestId("landing-creator-line");
    expect(line.textContent).toBe("A market you launch pays you a share of its fees when it is traded, and traders can win all of the vault you put into it.");
    expect(screen.getByTestId("landing-launch").compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(line.closest("details")).toBeNull();
  });
});
