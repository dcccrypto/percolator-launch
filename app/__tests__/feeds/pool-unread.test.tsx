// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { TokenFactsLine, type TokenResult } from "@/components/lean/addons/TokenPicker";

afterEach(cleanup);
const token = (liquidityUsd: number | null) => ({ mint: "m", liquidityUsd, ageHours: null, holders: null, check: { flags: [] } }) as unknown as TokenResult;

it.each([[null, "Pool could not be read"], [0, "Pool $0"], [900_000, "Pool $900,000"]] as const)("a pool sum of %s reads %s", (sum, words) => {
  render(<TokenFactsLine token={token(sum)} short />);
  expect(screen.getByTestId("token-facts-m").textContent).toContain(words);
});
