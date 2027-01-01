/** A visit that opens on the trade page: the other pages' code waits for the chart, whose library it would share the line with (next-pages.test.tsx has the other pages). */
import { act, render, screen } from "@testing-library/react";
import React, { useEffect } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { log, code } = vi.hoisted(() => { const log: string[] = []; return { log, code: (name: string) => () => { log.push(name); return { default: () => null }; } }; });
vi.mock("@/lib/engine/config", () => ({ isLeanEngine: () => true }));
vi.mock("@/components/lean/app/pages/LeanTrade", () => ({ default: function Trade() { useEffect(() => { log.push("own data asked"); }, []); return <p>first page</p>; } }));
vi.mock("@/components/lean/app/pages/LeanMarkets", code("markets"));
vi.mock("@/components/lean/app/pages/LeanCreate", code("create"));
vi.mock("@/components/lean/app/pages/LeanStake", code("stake"));
vi.mock("@/components/lean/app/pages/LeanPortfolio", code("portfolio"));

beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); window.history.replaceState(null, "", "/trade/abc"); });
afterEach(() => { vi.useRealTimers(); window.history.replaceState(null, "", "/"); });
const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

it("comes once the chart stands, and not before", async () => {
  const pages = await import("@/components/lean/app/pages"), { chartStands } = await import("@/lib/chart-first");
  render(<pages.LeanTrade />);
  await screen.findByText("first page");
  await later(15_000);
  expect(log).toEqual(["own data asked"]);
  chartStands();
  await later(3_000);
  expect(log).toEqual(["own data asked", "markets", "create", "stake", "portfolio"]);
});
