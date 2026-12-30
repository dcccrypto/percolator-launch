/** Where visitors stop: "wallet asked" in a build that has Privy (the public devnet uses the wallet adapter; count-steps.test.tsx). The stand-ins are those of ConnectButton.signin-loop. */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { COUNT_PATH, resetSteps } from "@/lib/obs/steps";

const { mockUsePrivy, mockUseWallets, mockLogout, mockSetPreferred, mockLogin, loginOpts, mockReset } =
  vi.hoisted(() => ({
    mockUsePrivy: vi.fn(),
    mockUseWallets: vi.fn(),
    mockLogout: vi.fn(async () => {}),
    mockSetPreferred: vi.fn(),
    mockLogin: vi.fn(),
    loginOpts: { current: null as null | { onComplete?: (a: unknown) => void } },
    mockReset: vi.fn(),
  }));

vi.mock("@/lib/config", () => ({ getConfig: () => ({ network: "devnet" }) }));
vi.mock("next/link", () => ({
  default: ({ href, children, ...p }: any) => <a href={href} {...p}>{children}</a>,
}));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("@/hooks/usePreferredWallet", async (orig) => ({
  ...(await orig<typeof import("@/hooks/usePreferredWallet")>()),
  usePreferredWallet: () => ({ preferredAddress: null, setPreferredAddress: mockSetPreferred }),
}));
vi.mock("@privy-io/react-auth", () => ({
  useConnectWallet: () => ({ connectWallet: vi.fn() }),
  useIdentityToken: () => ({ identityToken: null }),
  usePrivy: () => mockUsePrivy(),
  useLogin: (o: { onComplete?: (a: unknown) => void }) => {
    loginOpts.current = o;
    return { login: mockLogin };
  },
}));
vi.mock("@privy-io/react-auth/solana", () => ({
  useWallets: () => mockUseWallets(),
  useFundWallet: () => ({ fundWallet: vi.fn() }),
}));
vi.mock("@/lib/privy-reset", () => ({ resetPrivyConnection: (...a: unknown[]) => mockReset(...a) }));

import { ConnectButtonPrivyInner as PrivyInnerBase } from "@/components/wallet/ConnectButtonPrivyInner";
import { PrivyStateProvider } from "../helpers/privyBridge";

// Privy reaches the button through the bridge (the real bridge hook over the mocked SDK above).
const ConnectButtonPrivyInner = () => (
  <PrivyStateProvider>
    <PrivyInnerBase />
  </PrivyStateProvider>
);

const SIGNED_OUT = { ready: true, authenticated: false, logout: mockLogout, exportWallet: vi.fn(), user: null };
const SIGNED_IN = {
  ...SIGNED_OUT,
  authenticated: true,
  user: { wallet: { address: "SOLFLARE" }, linkedAccounts: [] },
};
const resetBtn = () => screen.queryByTestId("wallet-reset");
const clickConnect = () => fireEvent.click(screen.getByRole("button", { name: "Connect wallet" }));


describe("wallet asked, Privy", () => {
  let sent: string[] = [];
  beforeEach(() => {
    sent = []; sessionStorage.clear(); localStorage.clear(); resetSteps();
    vi.stubEnv("NEXT_PUBLIC_LEAN_ERROR_FALLBACK", "1");
    vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL, init: RequestInit) => { if (String(url) === COUNT_PATH) sent.push((JSON.parse(String(init.body)) as { step: string }).step); return new Response(null, { status: 204 }); }));
    mockUsePrivy.mockReturnValue(SIGNED_OUT); mockUseWallets.mockReturnValue({ ready: true, wallets: [] });
  });
  it("the press on Connect wallet", () => {
    render(<ConnectButtonPrivyInner />);
    expect(sent).toEqual([]);
    clickConnect();
    expect(mockLogin).toHaveBeenCalledTimes(1);
    expect(sent).toEqual(["wallet_asked"]);
  });
});
