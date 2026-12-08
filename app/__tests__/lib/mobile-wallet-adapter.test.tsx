/**
 * v22dev item 18: Android MWA must be told the deployment's cluster. wallet-adapter-react guesses it from the endpoint
 * ("devnet" in the URL, else mainnet-beta), and our endpoint is the same-origin /api/rpc proxy, so it guessed mainnet.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render } from "@testing-library/react";
import { isMwaPlatform, mwaCluster } from "@/lib/mobile-wallet-adapter";

const ANDROID_CHROME = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const ANDROID_WEBVIEW = "Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const DESKTOP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

describe("MWA platform + cluster", () => {
  it("only Android Chrome (not a WebView, not iOS or desktop) gets our MWA", () => {
    expect(isMwaPlatform(ANDROID_CHROME)).toBe(true);
    expect(isMwaPlatform(ANDROID_WEBVIEW)).toBe(false);
    expect(isMwaPlatform(IPHONE)).toBe(false);
    expect(isMwaPlatform(DESKTOP)).toBe(false);
    expect(isMwaPlatform(null)).toBe(false);
  });
  it("cluster follows the deployment network", () => {
    expect(mwaCluster("devnet")).toBe("devnet");
    expect(mwaCluster("mainnet")).toBe("mainnet-beta");
    expect(mwaCluster("testnet")).toBe("testnet");
  });
});

// The provider wiring: on Android the wallets list carries an MWA built with the devnet cluster.
const seen = vi.hoisted(() => ({ wallets: [] as Array<{ name: string; _cluster?: string }>, mwaConfig: null as null | Record<string, unknown> }));
vi.mock("@solana/wallet-adapter-react", async (orig) => ({
  ...(await orig<typeof import("@solana/wallet-adapter-react")>()),
  WalletProvider: ({ wallets, children }: { wallets: Array<{ name: string }>; children: React.ReactNode }) => {
    seen.wallets = wallets;
    return <>{children}</>;
  },
  ConnectionProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@solana-mobile/wallet-adapter-mobile", async (orig) => {
  const real = await orig<typeof import("@solana-mobile/wallet-adapter-mobile")>();
  class FakeMwa {
    name = real.SolanaMobileWalletAdapterWalletName;
    constructor(cfg: Record<string, unknown>) {
      seen.mwaConfig = cfg;
    }
  }
  return { ...real, SolanaMobileWalletAdapter: FakeMwa };
});
vi.mock("@/lib/config", async (orig) => ({
  ...(await orig<typeof import("@/lib/config")>()),
  getConfig: () => ({ network: "devnet", rpcUrl: "https://play.example/api/rpc" }),
}));
vi.mock("@solana/wallet-adapter-wallets", () => ({ SolflareWalletAdapter: class { name = "Solflare"; } }));
vi.mock("@/hooks/useWalletCompat", () => ({ useConnectionCompat: () => ({ connection: {} }) }));

afterEach(() => {
  vi.unstubAllGlobals();
  seen.wallets = [];
  seen.mwaConfig = null;
});

describe("WalletAdapterProviderClient registers MWA with the deployment cluster", () => {
  it("Android Chrome: MWA in the list, cluster devnet (not inferred from /api/rpc)", async () => {
    vi.stubGlobal("navigator", { ...globalThis.navigator, userAgent: ANDROID_CHROME });
    const { WalletAdapterProviderClient } = await import("@/components/providers/WalletAdapterProviderClient");
    render(<WalletAdapterProviderClient><div /></WalletAdapterProviderClient>);
    expect(seen.wallets.map((w) => w.name)).toContain("Mobile Wallet Adapter");
    expect(seen.mwaConfig?.cluster).toBe("devnet");
  });
  it("NEGATIVE CONTROL: desktop: no MWA added (picker unchanged)", async () => {
    vi.stubGlobal("navigator", { ...globalThis.navigator, userAgent: DESKTOP });
    const { WalletAdapterProviderClient } = await import("@/components/providers/WalletAdapterProviderClient");
    render(<WalletAdapterProviderClient><div /></WalletAdapterProviderClient>);
    expect(seen.wallets.map((w) => w.name)).not.toContain("Mobile Wallet Adapter");
    expect(seen.mwaConfig).toBeNull();
  });
});
