// @vitest-environment happy-dom
/** The launch page's own "Get free test money" is pressed when the wallet is short of SOL: a refusal there says where else devnet SOL comes from, as /faucet does. */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const faucet = { enabled: true, checked: true, busy: false, msg: null as string | null, claim: vi.fn() };
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: {}, error: null, addons: { loaded: true, ctx: {}, caps: { tokenMarkets: true } } }),
  useLeanAccount: () => ({ tokenBalance: 0n, refresh: vi.fn() }),
  useLeanAppFaucet: () => faucet,
}));
vi.mock("@/components/lean/app/shared", () => ({ isCreator: () => false, useOrderedMarkets: () => ({ ordered: [], items: [], nameOf: () => "", refresh: vi.fn() }) }));
vi.mock("@/components/lean/addons/LaunchTokenPanel", () => ({ LaunchTokenPanel: (p: { faucet?: React.ReactNode }) => <div>{p.faucet}</div> }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }) }));
vi.mock("next/navigation", () => ({ useSearchParams: () => null }));

import LeanCreate from "@/components/lean/app/pages/LeanCreate";

afterEach(() => { cleanup(); faucet.msg = null; });
const sol = () => screen.queryByRole("link", { name: "faucet.solana.com" });

describe("/create: the faucet's answer", () => {
  it("a refusal says where devnet SOL is also to be had", () => {
    faucet.msg = "This wallet already holds 1,330 test USDC.";
    render(<LeanCreate />);
    expect(sol()?.getAttribute("href")).toBe("https://faucet.solana.com");
  });
  it.each([null, "Test USDC sent, plus 0.03 SOL for fees."])("control: no such line beside %s", (msg) => {
    faucet.msg = msg;
    render(<LeanCreate />);
    expect(screen.getByTestId("lean-faucet")).toBeTruthy();
    expect(sol()).toBeNull();
  });
});
