/** A visit that opens on the trade page: the other pages' code waits for the chart, whose library it would share the line with (next-pages.test.tsx has the other pages). */
import { act, render, screen } from "@testing-library/react";
import React, { useEffect } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { log, code } = vi.hoisted(() => { const log: string[] = []; return { log, code: (name: string) => () => { log.push(name); return { default: () => null }; } }; });
vi.mock("@/lib/engine/config", () => ({ isLeanEngine: () => true }));
vi.mock("@/components/lean/app/pages/LeanTrade", () => ({ default: function Trade() { useEffect(() => { log.push("own data asked"); }, []); return <p>first page</p>; } }));
vi.mock("@/components/lean/app/pages/LeanLeaderboard", () => { log.push("leaderboard"); return { default: () => <p>second page</p> }; });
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
  await later(400); // no idle moment is waited for while the chart settles
  expect(log).toEqual(["own data asked", "markets", "create", "stake", "portfolio"]);
});

it("left before the chart stands: the others wait for the page that was pressed", async () => {
  vi.resetModules(); log.length = 0;
  const pages = await import("@/components/lean/app/pages"), first = await import("@/lib/chart-first");
  const { rerender } = render(<pages.LeanTrade />);
  await screen.findByText("first page");
  await later(4_000);
  first.pressed("/leaderboard");
  await later(2_000);
  expect(log).toEqual(["own data asked", "leaderboard"]);
  expect(first.mayFetchAhead()).toBe(false);
  rerender(<pages.LeanLeaderboard />);
  await screen.findByText("second page");
  expect(first.mayFetchAhead()).toBe(true);
});

it("the chart's library is asked for behind the page's own code, and only on the trade page", async () => {
  Object.defineProperty(window.navigator, "vendor", { value: "Google Inc.", configurable: true }); // jsdom says it is made by Apple, where nothing is asked for early (library-ahead.test.ts)
  for (const [at, want] of [["/trade/abc", 1], ["/markets", 0]] as const) {
    vi.resetModules(); window.history.replaceState(null, "", at);
    const asked = vi.fn(); vi.stubEnv("NEXT_PUBLIC_TV_LIBRARY_VERSION", "v1.0.0"); vi.stubEnv("NEXT_PUBLIC_TV_AHEAD", "/charting_library/bundles/library.0a.js"); vi.stubGlobal("fetch", async (u: string) => { asked(u); return new Response("x"); });
    await import("@/components/lean/app/pages");
    expect(asked).toHaveBeenCalledTimes(want);
  }
  vi.unstubAllEnvs(); vi.unstubAllGlobals();
});
