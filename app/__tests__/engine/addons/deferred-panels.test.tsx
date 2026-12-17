// @vitest-environment happy-dom
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { EarnTranchePanel } from "@/components/lean/addons/EarnTranchePanel";
import { PositionNftPanel } from "@/components/lean/addons/PositionNftPanel";
import { DEFERRED_TEXT } from "@/components/lean/addons/DeferredPanel";

const ctx = {} as AddonsContext; // a deferred panel touches nothing of the context: it cannot build or send an instruction
describe("deferred panels (old flow cannot run against the current interface)", () => {
  it("Earn tranches renders the disabled state and no button", () => {
    render(<EarnTranchePanel ctx={ctx} />);
    expect(screen.getByTestId("deferred-earn")).toHaveTextContent(DEFERRED_TEXT);
    expect(screen.getByTestId("deferred-earn")).toHaveAttribute("data-state", "deferred");
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
  it("Position NFTs renders the disabled state and no button", () => {
    render(<PositionNftPanel ctx={ctx} />);
    expect(screen.getByTestId("deferred-custody")).toHaveTextContent("see review-status");
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
});
