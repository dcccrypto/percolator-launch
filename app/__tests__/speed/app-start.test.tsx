// @vitest-environment happy-dom
/** What the app's start waits for on a slow phone: the header's button, the open page's code and /portfolio's first picture. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({ asked: [] as string[] }));
vi.mock("@/lib/engine/config", async (orig) => ({ ...(await orig<object>()), isLeanEngine: () => true }));

afterEach(cleanup);

describe("the header's connect button", () => {
  beforeEach(() => { vi.resetModules(); });
  afterEach(() => { vi.unstubAllEnvs(); });

  it("is there with the header itself, without waiting for a file of its own", async () => {
    vi.doMock("next/navigation", () => ({ usePathname: () => "/markets" }));
    vi.doMock("@/components/lean/app/LeanAppProvider", () => ({ useLeanAccount: () => ({ wallet: null, tokenBalance: 0n }) }));
    vi.doMock("@/hooks/useToast", () => ({ useToast: () => ({ toast: () => {} }) }));
    vi.doMock("@/hooks/useWalletAdapterAvailable", () => ({ useWalletAdapterAvailable: () => true }));
    vi.doMock("@solana/wallet-adapter-react", () => ({ useWallet: () => ({ wallets: [], wallet: null, select: () => {}, connect: async () => {}, disconnect: async () => {}, connected: false, publicKey: null, connecting: false }) }));
    const { TopBar } = await import("@/components/lean/shell/TopBar");
    render(<TopBar />);
    // no waitFor: the first commit already has the button that can be pressed
    expect(screen.getByTestId("wallet-connect").textContent).toBe("Connect wallet");
  });
});
