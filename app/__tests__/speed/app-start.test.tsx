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

describe("/portfolio's first picture", () => {
  const ATTR = "data-no-wallet";
  beforeEach(() => { vi.resetModules(); localStorage.clear(); document.documentElement.removeAttribute(ATTR); vi.stubGlobal("fetch", () => new Promise(() => {})); });
  afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.doUnmock("@/hooks/useWalletCompat"); });
  const head = async () => { const { bootScript } = await import("@/lib/engine/snapshot"); new Function(bootScript(undefined))(); return document.documentElement.hasAttribute(ATTR); };

  it("the <head> script marks a browser that remembers no wallet", async () => { expect(await head()).toBe(true); });
  it("and no other: a remembered wallet connects by itself, and is not asked to connect", async () => { localStorage.setItem("walletName", '"Phantom"'); expect(await head()).toBe(false); });
  it("a browser that refuses the store is not marked", async () => { vi.stubGlobal("localStorage", { getItem: () => { throw new Error("refused"); } }); expect(await head()).toBe(false); });
  it("Privy's build keeps its own record, so nothing is marked there", async () => { vi.stubEnv("NEXT_PUBLIC_PRIVY_APP_ID", "app"); expect(await head()).toBe(false); });

  it("the mark's key is the one the wallet library writes", async () => {
    const { useWallet, WalletProvider } = await import("@solana/wallet-adapter-react");
    const { BaseWalletAdapter, WalletReadyState } = await import("@solana/wallet-adapter-base");
    const { useEffect } = await import("react");
    class One extends BaseWalletAdapter { name = "One" as never; url = ""; icon = ""; readyState = WalletReadyState.Installed; publicKey = null; connecting = false; supportedTransactionVersions = null; async connect() {} async disconnect() {} async sendTransaction(): Promise<never> { throw new Error("no"); } }
    const Pick = () => { const { select } = useWallet(); useEffect(() => { select("One" as never); }, [select]); return null; };
    const wallets = [new One()];
    render(<WalletProvider wallets={wallets}><Pick /></WalletProvider>);
    await vi.waitFor(() => expect(localStorage.getItem("walletName")).toBe('"One"'));
  });

  const frame = async (wallet: { publicKey: unknown; connecting: boolean }) => {
    vi.doMock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => wallet }));
    const { PortfolioFrame } = await import("@/components/lean/app/PortfolioFrame");
    return render(<PortfolioFrame />).container;
  };
  it("the server's HTML holds both sentences, and the style shows one of them", async () => {
    const box = await frame({ publicKey: null, connecting: false });
    expect(box.querySelector(".k-visitor")?.textContent).toContain("Connect a wallet to see your portfolio.");
    expect(box.querySelector(".k-known")?.textContent).toContain("Your portfolio is loading.");
    // the arrived page is looked for by this id: the frame must not carry it
    expect(box.querySelector('[data-testid="lean-portfolio-page"]')).toBeNull();
    const { readFileSync } = await import("node:fs");
    const css = readFileSync("app/globals.css", "utf8");
    expect(css).toContain(".k-visitor { display: none; }");
    expect(css).toContain(`html[${ATTR}] .k-visitor { display: block; }`);
    expect(css).toContain(`html[${ATTR}] .k-known { display: none; }`);
  });
  it.each([[{ publicKey: {}, connecting: false }], [{ publicKey: null, connecting: true }]])("with a wallet connected or connecting (%j) nobody is told to connect, whatever the mark says", async (wallet) => {
    document.documentElement.setAttribute(ATTR, "");
    const box = await frame(wallet);
    expect(box.textContent).not.toContain("Connect a wallet");
    expect(box.querySelector(".k-known")).toBeNull();
    expect(box.textContent).toContain("Your portfolio is loading.");
  });
});
