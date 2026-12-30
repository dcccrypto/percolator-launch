/** @vitest-environment jsdom */
/** A token that cannot have a market says so in red before the reason; one that can, or is not judged yet, does not. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";

const api = vi.hoisted(() => ({ search: vi.fn() }));
vi.mock("@/lib/feeds/client", async (real) => ({ ...(await real<object>()), searchTokens: api.search, listFeeds: async () => null }));

import { TokenPicker } from "@/components/lean/addons/TokenPicker";

const mint = "BDuoxkANtohtpLpsra97eZ96eMr9rmWY46u5Actkpump", why = "This token's pools hold $10. A market needs at least $25,000.";
const SAID = "Market cannot be created for this token at this time. Reason: ";
const token = (check: object) => ({ mint, symbol: "AI", name: "Alien Inu", priceUsd: 0.00005, liquidityUsd: 0, holders: 897, ageHours: 2, check: { flags: [], reasons: [], ...check } });
const search = async (check: object) => {
  api.search.mockResolvedValue([token(check)]); render(<TokenPicker onPick={() => {}} />);
  fireEvent.change(screen.getByTestId("token-search"), { target: { value: "alien" } });
  await act(async () => { await vi.advanceTimersByTimeAsync(400); });
  expect(screen.getByTestId(`token-result-${mint}`)).toBeTruthy();
};
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { cleanup(); vi.useRealTimers(); api.search.mockReset(); });

describe("a token that cannot have a market", () => {
  it("says so in red, and the reason follows in the same line", async () => {
    await search({ status: "refused", reasons: [why, "second"] });
    const red = screen.getByTestId("no-market");
    expect(red.className).toContain("text-short"); expect(red.parentElement!.textContent).toBe(`${SAID}${why}`);
  });
  it("is not said of a token that can have one", async () => {
    await search({ status: "ok" }); expect(screen.queryByTestId("no-market")).toBeNull();
  });
  it("is not said of a token that is not judged yet", async () => {
    await search({ status: "refused", later: true, reasons: ["Not checked yet. Pick it, and it is checked at once."] });
    expect(screen.queryByTestId("no-market")).toBeNull(); expect(screen.getByTestId(`token-reasons-${mint}`).textContent).toContain("Not checked yet");
  });
});
