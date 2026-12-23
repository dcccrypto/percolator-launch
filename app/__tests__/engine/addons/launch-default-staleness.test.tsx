// @vitest-environment happy-dom
/** ui-lp-withdraw-1222: new markets are born with maxStaleness 1500 slots (600 s, about 10 min; canon range 300-1500) instead of 600 slots, so the keeper has time before anyone can force a wind-down. */
import { describe, it, expect, vi, afterEach } from "vitest";
import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { DEFAULT_LAUNCH } from "@/lib/engine/addons/launcher/plans";

const launch = vi.fn(async () => null);
const feedKey = Keypair.generate().publicKey;
const L = {
  markets: [], feeds: [{ label: "BTC / USD", symbol: "BTC", feed: feedKey, feedType: 0, feedId: Buffer.alloc(32, 1), shard: 0 }],
  cfg: { minTradeFeeBps: 0n, protocolBps: 1000n, bufferBps: 1000n, lpBps: 1000n }, gate: null,
  marks: { BTC: 100_000_000_000n }, publishTimes: { BTC: Math.floor(Date.now() / 1000) },
  refresh: async () => {}, error: null, busy: false, status: null, pending: null, last: null, waiting: null, cancelWait: () => {}, watchFeed: () => {}, launch, resume: async () => null,
};
vi.mock("@/hooks/lean/addons/useLauncher", () => ({ useLauncher: () => L }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: Keypair.generate().publicKey }) }));
vi.mock("@/components/lean/addons/LauncherMarketsTable", () => ({ LauncherMarketsTable: () => null }));
afterEach(cleanup);

describe("default max price age of a new market", () => {
  it("the default is 1500 slots", () => { expect(DEFAULT_LAUNCH.maxStaleness).toBe(1500n); });
  it("the form shows 600 seconds, says what it means, and launches with 1500 slots when left alone", async () => {
    const { CreateMarketPanel } = await import("@/components/lean/addons/CreateMarketPanel");
    const r = render(<CreateMarketPanel ctx={{ dep: { feedRelay: null } } as never} />);
    expect((r.getByTestId("launcher-age") as HTMLInputElement).value).toBe("600");
    expect(r.getByTestId("launcher-age-note").textContent).toMatch(/600 seconds, about 10 minutes.*anyone can start a wind-down/);
    fireEvent.click(r.getByTestId("launcher-submit"));
    expect(launch).toHaveBeenCalledTimes(1);
    expect((launch.mock.calls[0] as unknown as [{ maxStaleness: bigint }])[0].maxStaleness).toBe(1500n);
  });
});
