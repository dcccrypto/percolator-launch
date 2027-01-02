// @vitest-environment happy-dom
/**
 * An Android browser: wallet-adapter adds its own link to a wallet app there. It connects, it cannot sign what this app builds, and it was told Mainnet. The link below is the real one, made by the real
 * provider; only what a wallet app answered on an earlier visit is written down (its authorization, in the place the link keeps it).
 */
import React, { useContext, useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useWallet } from "@solana/wallet-adapter-react";
import { Keypair, SystemProgram, Transaction } from "@solana/web3.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock("@solana/wallet-adapter-wallets", () => ({ SolflareWalletAdapter: class { name = "Solflare"; url = ""; icon = ""; readyState = "Loadable"; publicKey = null; connected = false; connecting = false; on() { return this; } off() { return this; } } }));
import WalletAdapterProviderClient from "@/components/providers/WalletAdapterProviderClient";
import { ConnectButton } from "@/components/wallet/ConnectButton";
import { ToastProvider } from "@/hooks/useToast";
import { WalletAdapterAvailableContext } from "@/hooks/useWalletAdapterAvailable";
import { WalletApiContext, type WalletApi } from "@/hooks/walletApiContext";
import { __setEngineForTest } from "@/lib/engine/config";
import { ANDROID_WALLET_LINK } from "@/lib/wallet-adapter-network";

const LINK = "Mobile Wallet Adapter", kp = Keypair.generate(), b64 = Buffer.from(kp.publicKey.toBytes()).toString("base64");
let w!: ReturnType<typeof useWallet>, api!: WalletApi;
const Probe = () => { w = useWallet(); api = useContext(WalletApiContext) as WalletApi; return null; };
const Site = () => { const [on] = useState(true); return <ToastProvider><WalletAdapterAvailableContext.Provider value={on}><WalletAdapterProviderClient><ConnectButton /><Probe /></WalletAdapterProviderClient></WalletAdapterAvailableContext.Provider></ToastProvider>; };

beforeEach(() => {
  localStorage.clear(); __setEngineForTest("lean"); vi.spyOn(console, "error").mockImplementation(() => {});
  Object.defineProperty(window, "isSecureContext", { configurable: true, value: true });
  Object.defineProperty(navigator, "userAgent", { configurable: true, value: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36" });
  localStorage.setItem("SolanaMobileWalletAdapterDefaultAuthorizationCache", JSON.stringify({ accounts: [{ address: b64, publicKey: Object.fromEntries([...kp.publicKey.toBytes()].map((b, i) => [i, b])) }], auth_token: "t", wallet_uri_base: "", chain: "solana:mainnet", capabilities: { features: ["solana:signTransactions"], supports_sign_and_send_transactions: false } }));
});
afterEach(() => { cleanup(); __setEngineForTest(null); vi.restoreAllMocks(); });

it("the link is there (the provider added it) but is not offered: the ways into a wallet's own browser are", async () => {
  render(<Site />); await waitFor(() => expect(w.wallets.map((x) => x.adapter.name)).toContain(LINK)); expect(ANDROID_WALLET_LINK).toBe(LINK);
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  fireEvent.click(screen.getByTestId("wallet-connect"));
  expect(screen.queryByText(LINK)).toBeNull(); expect(screen.getByTestId("wallet-open-in-phantom")).toBeTruthy(); expect(screen.getByTestId("wallet-open-in-solflare")).toBeTruthy();
  vi.unstubAllGlobals();
});
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
// on iOS Safari the bare row goes to the same link as "Open in Solflare"; elsewhere it loads Solflare's own connect code, which that link does not
it("a phone with no wallet is told which to install and where the how-to is; on iPhone it gets no bare Solflare row, which Android and a desktop keep", async () => {
  Object.defineProperty(navigator, "userAgent", { configurable: true, value: IPHONE });
  render(<Site />); await waitFor(() => expect(w.wallets.map((x) => x.adapter.name)).toContain("Solflare"));
  fireEvent.click(screen.getByTestId("wallet-connect"));
  expect(screen.queryByTestId("wallet-none")).toBeNull(); expect(screen.getByRole("button", { name: "Solflare" })).toBeTruthy();
  fireEvent.click(screen.getByTestId("wallet-connect"));
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  fireEvent.click(screen.getByTestId("wallet-connect"));
  const head = screen.getByTestId("wallet-none");
  expect(head.textContent).toContain("No wallet yet? Install Phantom, then come back and press Open in Phantom");
  expect(head.querySelector("a")!.getAttribute("href")).toBe("/try"); expect(head.querySelector("a")!.textContent).toBe("How to try it");
  expect(screen.queryByRole("button", { name: "Solflare" })).toBeNull();
  expect(screen.getByTestId("wallet-open-in-solflare")).toBeTruthy(); expect(screen.getByText("Install Phantom")).toBeTruthy();
  vi.unstubAllGlobals();
});
it("an Android phone with no wallet is told the same and keeps the bare Solflare row", async () => {
  render(<Site />); await waitFor(() => expect(w.wallets.map((x) => x.adapter.name)).toContain("Solflare"));
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  fireEvent.click(screen.getByTestId("wallet-connect"));
  expect(screen.getByTestId("wallet-none")).toBeTruthy(); expect(screen.getByRole("button", { name: "Solflare" })).toBeTruthy();
  vi.unstubAllGlobals();
});
it("whoever used it on an earlier visit is not connected through it again", async () => {
  localStorage.setItem("walletName", JSON.stringify(LINK));
  render(<Site />); await waitFor(() => expect(w.wallet?.adapter.name).toBe(LINK)); await act(async () => { await new Promise((r) => setTimeout(r, 100)); });
  expect(w.connected).toBe(false); expect(screen.getByTestId("wallet-connect").textContent).toBe("Connect wallet");
});
it("why: connected, it refuses each transaction of this app before the wallet opens. When this row turns green for a signature, the link can be offered again", async () => {
  localStorage.setItem("walletName", JSON.stringify(LINK));
  render(<Site />); await waitFor(() => expect(w.wallet?.adapter.name).toBe(LINK));
  await act(async () => { await w.wallet!.adapter.autoConnect(); await new Promise((r) => setTimeout(r, 100)); });
  expect(api.publicKey?.toBase58()).toBe(kp.publicKey.toBase58());
  const t = new Transaction().add(SystemProgram.transfer({ fromPubkey: kp.publicKey, toPubkey: kp.publicKey, lamports: 1 })); t.feePayer = kp.publicKey; t.recentBlockhash = Keypair.generate().publicKey.toBase58();
  await expect(api.signTransaction!(t)).rejects.toThrow(/Signature verification failed/);
});
