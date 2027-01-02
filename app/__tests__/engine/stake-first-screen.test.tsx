// @vitest-environment happy-dom
/**
 * /stake while its reads are on their way: what is drawn for loading is more than a screen high, so nothing in sight moves when the rows come; and the vaults,
 * which are only to look at, are drawn from the last known list while the live one is not there. The funds and their amounts come from the live list alone.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { SWRConfig } from "swr";
import { Keypair, PublicKey } from "@solana/web3.js";
import { tradingStateOf } from "@/lib/engine/addons/views/enable";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "./addons/limits-fixture";

const h = vi.hoisted(() => ({ adapter: {} as object | null, items: undefined as unknown[] | undefined, early: undefined as unknown[] | undefined, asked: [] as unknown[] }));
vi.mock("@/lib/engine/config", async (orig) => ({ ...(await orig<object>()), isLeanEngine: () => true }));
vi.mock("@/lib/engine/indexer-url", () => ({ indexerUrl: () => null }));
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/stake" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null, connected: false }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/views/stake", async (orig) => ({ ...(await orig<object>()), readFunds: async (_c: unknown, markets: unknown) => { h.asked.push(markets); return { funds: [], unread: 0 }; } }));
vi.mock("@/components/lean/app/pages/portfolio/names", () => ({ useNamed: () => () => ({ name: "M", mint: null, listed: true, per: 1n }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: h.adapter, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: false, caps: {}, ctx: {}, error: null } }),
  useLeanMarkets: () => ({ items: h.items, early: h.early, earlyAt: h.early ? Date.now() : undefined, lpResults: [], pressCount: 0, busy: null, status: null, actionError: null, loaded: false, addonsError: null, error: null }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: null, quoteDecimals: 6, vault: null, tokenBalance: 0n }),
}));
import LeanStake from "@/components/lean/app/pages/LeanStake";
import StakeLoading from "@/app/stake/loading";

const U = 1_000_000n, owner = Keypair.generate().publicKey, market = Keypair.generate().publicKey;
const old = { address: market, label: "M", markPrice: 100n * U, funding: {} as never, relayCfg: PublicKey.default, limits: null, limitsInput: fixtureLimits, coreState: {} as never, status: 0,
  riskCfg: owner, position: null, nowSlot: 300n, creator: owner, launchedBy: owner, record: null, trading: tradingStateOf({ cfg: { lpAuth: owner }, lpEquity: 1_234n * U }), margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n } } as unknown as MarketItem;

const page = () => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}><LeanStake /></SWRConfig>);

beforeEach(() => { h.adapter = {}; h.items = undefined; h.early = undefined; h.asked = []; vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { headers: { "content-type": "application/json" } }))); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("/stake while it loads", () => {
  it("the route's loading frame is at least a whole screen high", () => {
    render(<StakeLoading />);
    expect(screen.getByTestId("stake-early-funds").closest(".min-h-dvh")).not.toBeNull();
  });
  it("before the app is ready the frame keeps a screen's height", () => {
    h.adapter = null;
    page();
    expect(screen.getByTestId("stake-early-funds").closest(".min-h-dvh")).not.toBeNull();
  });
  it("the funds table stands in with more rows than a screen holds", () => {
    page();
    expect(within(screen.getByTestId("stake-funds")).getAllByRole("row").length).toBeGreaterThan(20);
  });
  it("the vaults are drawn from the last known list, and nothing of the funds is read from it", async () => {
    h.early = [old];
    page();
    await waitFor(() => expect(screen.getByTestId("vault-size").textContent).toContain("1,234"));
    expect(screen.queryByTestId("fund-row")).toBeNull();
    expect(h.asked).toEqual([]);
  });
});
