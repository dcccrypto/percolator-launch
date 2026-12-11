/** ux-1209 F2: raw program logs from the batch fallback sit under a closed "Technical details", not under the error. */
import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { LaunchProgress } from "@/components/create/LaunchProgress";

type ProgressState = Parameters<typeof LaunchProgress>[0]["state"];
const failed = {
  step: 0, loading: false, slabAddress: null, txSigs: [], stepLabel: "Create market",
  error: "Creating the market failed: The network's pre-check refused this step, so nothing was sent and no SOL was spent on it.",
  batchFallbackReason: 'Transaction simulation failed: {"InstructionError":[5,"InvalidInstructionData"]}',
} as unknown as ProgressState;

describe("LaunchProgress error panel (F2)", () => {
  it("folds the raw fallback reason into a closed Technical details", () => {
    render(<LaunchProgress state={failed} onReset={vi.fn()} onRetry={vi.fn()} />);
    const det = screen.getByTestId("wizard-error-details") as HTMLDetailsElement;
    expect(det.tagName).toBe("DETAILS");
    expect(det.open).toBe(false);
    expect(det.textContent).toMatch(/InstructionError/);
    expect(screen.getByTestId("wizard-error").firstElementChild?.textContent).toMatch(/nothing was sent/);
  });
});
