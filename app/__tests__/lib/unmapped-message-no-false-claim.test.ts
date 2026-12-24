/**
 * v22dev item 16: the unmapped fallback must never claim nothing was sent. An unknown error can come after
 * the transaction was broadcast, and "nothing was sent" invites a second open or deposit.
 */
import { describe, it, expect, vi } from "vitest";
import { humanizeError, UNMAPPED_MESSAGE } from "@/lib/errorMessages";

describe("unmapped fallback copy", () => {
  it("does not claim nothing was sent, and tells the user to check before retrying", () => {
    expect(UNMAPPED_MESSAGE).not.toMatch(/nothing was sent/i);
    expect(UNMAPPED_MESSAGE).toMatch(/check your positions/i);
  });

  it("humanizeError's free-text fallback is that line", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(humanizeError("socket hang up after send")).toBe(UNMAPPED_MESSAGE);
    warn.mockRestore();
  });
});
