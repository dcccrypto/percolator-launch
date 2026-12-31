// @vitest-environment happy-dom
/** Where visitors stop: a market's page shown, and the way to test money in the header for who has none. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { SWRConfig } from "swr";

const s = vi.hoisted(() => ({ items: undefined as unknown[] | undefined, wallet: null as unknown, tokenBalance: null as bigint | null }));
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/trade", useSearchParams: () => new URLSearchParams() }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/components/wallet/ConnectButtonLazy", () => ({ ConnectButton: () => <button type="button">Connect</button> }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null, connected: false }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/components/lean/app/trade/LeanChart", () => ({ LeanChart: () => <div /> }));
vi.mock("@/components/lean/app/LeanAppProvider", async (o) => ({
  ...(await o<object>()),
  useLeanApp: () => ({ adapter: { seatsOnly: true }, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: { tokenMarkets: true }, ctx: null, error: null } }),
  useLeanMarkets: () => ({ refresh: async () => {}, look: () => {}, items: s.items, busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: s.wallet, quoteDecimals: 6, vault: null, account: null, tokenBalance: s.tokenBalance, refresh: async () => {} }),
}));
import { COUNT_PATH, resetSteps } from "@/lib/obs/steps";
import LeanTrade from "@/components/lean/app/pages/LeanTrade";
import { TopBar } from "@/components/lean/shell/TopBar";
import { noteLaunched, justLaunched } from "@/lib/engine/addons/launcher/just-launched";

let sent: string[] = [];
const k = () => Keypair.generate().publicKey;
const wrap = (x: React.ReactNode) => <SWRConfig value={{ provider: () => new Map() }}>{x}</SWRConfig>;
beforeEach(() => {
  sent = []; Object.assign(s, { items: undefined, wallet: null, tokenBalance: null }); sessionStorage.clear(); localStorage.clear(); resetSteps();
  vi.stubEnv("NEXT_PUBLIC_LEAN_ERROR_FALLBACK", "1"); vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", "devnet");
  vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => { if (String(url) === COUNT_PATH) sent.push((JSON.parse(String(init!.body)) as { step: string }).step); return new Response("{}", { status: 200 }); }));
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("a market's page", () => {
  it("counts once the market is on the screen, not while there is none", () => {
    const market = k(), creator = k();
    noteLaunched({ market, record: k(), creator, label: "WIF", asset: null, price: 0n, margins: { imBps: 1000n, mmBps: 500n }, feed: null } as never);
    const it = justLaunched().find((x) => x.address.equals(market)) ?? justLaunched()[0];
    const ui = () => wrap(<LeanTrade market={market.toBase58()} />), r = render(ui());
    expect(sent).toEqual([]);
    s.items = [it]; r.rerender(ui());
    expect(sent).toEqual(["market_opened"]);
  });
});

describe("the faucet link in the header", () => {
  /** shown from a desktop's width = the class that hides it there is absent; a phone always shows it (up to 359 px excepted, as before) */
  const wide = (wallet: unknown, tokenBalance: bigint | null) => { s.wallet = wallet; s.tokenBalance = tokenBalance; render(<TopBar />); const a = screen.getByTestId("phone-faucet"); expect(a.getAttribute("href")).toBe("/faucet"); const shown = !a.className.split(" ").includes("md:hidden"); cleanup(); return shown; };
  it("is there on a wide screen for a visitor with no wallet", () => expect(wide(null, null)).toBe(true));
  it("is there for a wallet with no test money", () => expect(wide(k(), 0n)).toBe(true));
  it("is not there for a wallet that has test money", () => expect(wide(k(), 5_000_000n)).toBe(false));
  it("is not there while a wallet's money is not read yet", () => expect(wide(k(), null)).toBe(false));
});
