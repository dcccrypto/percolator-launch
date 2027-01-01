/** The code of the pages the navigation leads to is fetched once the first page is up and idle, one after the other, so that the first change of page does not wait for it. */
import { act, render, screen } from "@testing-library/react";
import React, { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** what happened, in order: a page's code arriving, the first page's own request */
const { log, code } = vi.hoisted(() => {
  const log: string[] = [];
  return { log, code: (name: string) => () => { log.push(name); return { default: () => null }; } };
});
vi.mock("@/lib/engine/config", () => ({ isLeanEngine: () => true }));
vi.mock("@/components/lean/app/pages/LeanLeaderboard", () => ({ default: function Board() { useEffect(() => { log.push("own data asked"); }, []); return <p>first page</p>; } }));
vi.mock("@/components/lean/app/pages/LeanMarkets", code("markets"));
vi.mock("@/components/lean/app/pages/LeanTrade", code("trade"));
vi.mock("@/components/lean/app/pages/LeanCreate", code("create"));
vi.mock("@/components/lean/app/pages/LeanStake", code("stake"));
vi.mock("@/components/lean/app/pages/LeanPortfolio", code("portfolio"));
vi.mock("@/components/lean/app/pages/LeanFaucet", code("faucet"));

const NEXT = ["markets", "trade", "create", "stake", "portfolio"];
const line = (connection: object | undefined) => Object.defineProperty(navigator, "connection", { configurable: true, value: connection });

async function openFirstPage() {
  const pages = await import("@/components/lean/app/pages");
  render(<pages.LeanLeaderboard />);
  await screen.findByText("first page");
  return pages;
}
const later = () => act(async () => { await vi.advanceTimersByTimeAsync(5_000); });

describe("the next pages' code", () => {
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); vi.resetModules(); log.length = 0; });
  afterEach(() => { vi.useRealTimers(); line(undefined); });

  it("is not asked for before a page is on the screen", async () => {
    await import("@/components/lean/app/pages");
    await later();
    expect(log).toEqual([]);
  });

  it("comes after the first page has asked for its data, for the pages of the navigation and no other", async () => {
    await openFirstPage();
    expect(log).toEqual(["own data asked"]);
    await later();
    expect(log).toEqual(["own data asked", ...NEXT]);
  });

  it.each([[{ saveData: true }], [{ effectiveType: "2g" }], [{ effectiveType: "slow-2g" }]])("is left alone on %j", async (connection) => {
    line(connection);
    await openFirstPage();
    await later();
    expect(log).toEqual(["own data asked"]);
  });
});
