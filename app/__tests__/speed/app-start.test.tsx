// @vitest-environment happy-dom
/** What the app's start waits for on a slow phone: the header's button, the open page's code and /portfolio's first picture. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const h = vi.hoisted(() => ({ asked: [] as string[] }));
vi.mock("@/lib/engine/config", async (orig) => ({ ...(await orig<object>()), isLeanEngine: () => true }));

afterEach(cleanup);

describe("the header's connect button", () => {
  beforeEach(() => { vi.resetModules(); });
  afterEach(() => { for (const m of ["next/navigation", "@/components/lean/app/LeanAppProvider", "@/hooks/useToast", "@/hooks/useWalletAdapterAvailable", "@solana/wallet-adapter-react"]) vi.doUnmock(m); });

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

describe("the open page's code", () => {
  beforeEach(() => { vi.resetModules(); h.asked.length = 0; });

  it("is asked for while the wallet library's file is still on its way", async () => {
    vi.doMock("@/components/lean/app/pages", () => { h.asked.push("pages"); return {}; });
    // the wallet library never arrives: nothing under it is drawn
    vi.doMock("@/components/providers/WalletProvider", () => ({ WalletProvider: () => null }));
    const { Providers } = await import("@/app/providers");
    render(<Providers><p>page</p></Providers>);
    await vi.waitFor(() => expect(h.asked).toEqual(["pages"]));
  });
});
