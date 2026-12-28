/**
 * Port of launch #4022: Android Chrome MWA must be registered with the deployment's
 * cluster (devnet/testnet/mainnet-beta) rather than letting @solana/wallet-adapter-react
 * guess mainnet-beta from our same-origin /api/rpc endpoint.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render } from "@testing-library/react";

const ANDROID_CHROME =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const ANDROID_WEBVIEW =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36";
const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const DESKTOP =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const seen = vi.hoisted(() => ({
  wallets: [] as Array<{ name: string }>,
  mwaConfig: null as null | Record<string, unknown>,
}));

vi.mock("@solana/wallet-adapter-react", async (orig) => ({
  ...(await orig<typeof import("@solana/wallet-adapter-react")>()),
  WalletProvider: ({ wallets, children }: { wallets: Array<{ name: string }>; children: React.ReactNode }) => {
    seen.wallets = wallets;
    return <>{children}</>;
  },
  ConnectionProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock("@solana-mobile/wallet-adapter-mobile", () => {
  class FakeMwa {
    name = "Mobile Wallet Adapter";
    constructor(cfg: Record<string, unknown>) {
      seen.mwaConfig = cfg;
    }
  }
  return {
    SolanaMobileWalletAdapterWalletName: "Mobile Wallet Adapter",
    SolanaMobileWalletAdapter: FakeMwa,
    createDefaultAddressSelector: () => ({}),
    createDefaultAuthorizationResultCache: () => ({}),
    createDefaultWalletNotFoundHandler: () => async () => {},
  };
});

vi.mock("@/lib/config", async (orig) => ({
  ...(await orig<typeof import("@/lib/config")>()),
  getConfig: () => ({ network: "devnet", rpcUrl: "https://play.example/api/rpc" }),
}));

vi.mock("@solana/wallet-adapter-wallets", () => ({
  SolflareWalletAdapter: class {
    name = "Solflare";
  },
}));

vi.mock("@/hooks/useWalletCompat", () => ({
  useConnectionCompat: () => ({ connection: {} }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  seen.wallets = [];
  seen.mwaConfig = null;
});

describe("WalletAdapterProviderClient MWA cluster wiring (#4022)", () => {
  it("Android Chrome registers MWA with deployment cluster devnet (not inferred mainnet-beta)", async () => {
    vi.stubGlobal("navigator", { ...globalThis.navigator, userAgent: ANDROID_CHROME });
    const { WalletAdapterProviderClient } = await import("@/components/providers/WalletAdapterProviderClient");
    render(
      <WalletAdapterProviderClient>
        <div />
      </WalletAdapterProviderClient>,
    );
    expect(seen.wallets.map((w) => w.name)).toContain("Mobile Wallet Adapter");
    expect(seen.mwaConfig?.cluster).toBe("devnet");
  });

  it("negative control: desktop, iPhone, and Android WebView do not add MWA", async () => {
    const { WalletAdapterProviderClient } = await import("@/components/providers/WalletAdapterProviderClient");
    for (const ua of [DESKTOP, IPHONE, ANDROID_WEBVIEW]) {
      seen.wallets = [];
      seen.mwaConfig = null;
      vi.stubGlobal("navigator", { ...globalThis.navigator, userAgent: ua });
      render(
        <WalletAdapterProviderClient>
          <div />
        </WalletAdapterProviderClient>,
      );
      expect(seen.wallets.map((w) => w.name)).not.toContain("Mobile Wallet Adapter");
      expect(seen.mwaConfig).toBeNull();
    }
  });
});
