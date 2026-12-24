/** The legacy "Fund your account" modal funds the legacy mint; on the Lean engine it must not mount (it covered the page). */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render } from "@testing-library/react";

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ connected: true }) }));
vi.mock("next/dynamic", () => ({ default: () => () => <div data-testid="legacy-faucet-modal" /> }));

import { __setEngineForTest } from "@/lib/engine/config";
import { DevnetFaucetModal } from "@/components/devnet/DevnetFaucetModalLazy";

afterEach(() => __setEngineForTest(null));

describe("DevnetFaucetModal engine gate", () => {
  it("mounts for a connected wallet on the Rust engine", () => {
    __setEngineForTest("rust");
    const { queryByTestId } = render(<DevnetFaucetModal />);
    expect(queryByTestId("legacy-faucet-modal")).not.toBeNull();
  });
  it("does not mount on the Lean engine", () => {
    __setEngineForTest("lean");
    const { queryByTestId } = render(<DevnetFaucetModal />);
    expect(queryByTestId("legacy-faucet-modal")).toBeNull();
  });
});

vi.mock("@/lib/mock-mode", () => ({ isMockMode: () => false }));
import { WalletChrome } from "@/components/layout/WalletChrome";

describe("WalletChrome engine gate", () => {
  it("mounts legacy wallet chrome on the Rust engine", () => {
    __setEngineForTest("rust");
    const { queryAllByTestId } = render(<WalletChrome />);
    expect(queryAllByTestId("legacy-faucet-modal").length).toBe(3);
  });
  it("does not mount it on the Lean engine", () => {
    __setEngineForTest("lean");
    const { queryAllByTestId } = render(<WalletChrome />);
    expect(queryAllByTestId("legacy-faucet-modal").length).toBe(0);
  });
});
