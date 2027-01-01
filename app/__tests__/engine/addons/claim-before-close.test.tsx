// @vitest-environment happy-dom
/** Both pages with "Close open positions" tell the panel what waits for this wallet's Claim: the sentence before that button goes by it. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { SWRConfig } from "swr";

const U = 1_000_000n;
const h = vi.hoisted(() => ({ wallet: null as unknown, items: [] as unknown[], earned: undefined as unknown, id: "" }));
vi.mock("next/navigation", () => ({ useParams: () => ({ market: h.id }), useRouter: () => ({ push: () => {}, prefetch: () => {} }), usePathname: () => "/x" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: h.wallet, connected: true }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/components/lean/addons/CreatorEarnings", async (o) => ({ ...(await o<object>()), useEarnings: () => ({ data: h.earned, error: null, mutate: () => {} }) }));
vi.mock("@/components/lean/addons/LiquidityWithdrawPanel", async (o) => ({ ...(await o<object>()), LiquidityWithdrawPanel: ({ waits }: { waits?: bigint }) => <i data-testid="panel">{String(waits)}</i> }));
vi.mock("@/hooks/lean/addons/useMarketNames", async (o) => ({ ...(await o<object>()), useOldNames: () => () => undefined }));
vi.mock("@/components/lean/app/LeanAppProvider", async (o) => ({
  ...(await o<object>()),
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: { dep: {} }, error: null } }),
  useLeanMarkets: () => ({ items: h.items, busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null, lpResults: [], pressCount: 0 }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: h.wallet, quoteDecimals: 6, vault: null, account: null }),
}));
import LeanCreatorMarket from "@/components/lean/app/pages/LeanCreatorMarket";
import LeanMyMarkets from "@/components/lean/app/pages/LeanMyMarkets";
import { tradingStateOf } from "@/lib/engine/addons/views/enable";
import { fixtureLimits } from "./limits-fixture";

afterEach(cleanup);
describe.each([["the market's page", LeanCreatorMarket], ["the card on My markets", LeanMyMarkets]] as const)("%s", (_n, Page) => {
  it.each([["what waits for its creator", "me", 2n * U, "2000000"], ["nothing waits", "me", 0n, "0"], ["the fees are another wallet's, who has the Claim button", "other", 2n * U, "0"], ["not read", null, 0n, "undefined"]] as const)("%s", async (_w, whose, claimable, says) => {
    const at = Keypair.generate().publicKey, me = Keypair.generate().publicKey, record = Keypair.generate().publicKey; h.id = at.toBase58(); h.wallet = me;
    h.items = [{ address: at, label: "AAA", asset: "AAA", markPrice: 100n * U, unitExp: 0, funding: { kind: "none" }, relayCfg: null, limits: null, limitsInput: { ...fixtureLimits, cfg: { ...fixtureLimits.cfg, lpAuth: me } }, riskCfg: Keypair.generate().publicKey, creator: me, record, lpAuth: me, trading: tradingStateOf({ cfg: { lpAuth: me }, lpEquity: 10n * U } as never), position: null, nowSlot: 1n, status: 0, baseListed: true, halted: false, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n } }];
    h.earned = whose ? new Map([[h.id, { market: at, record, creator: whose === "me" ? me : record, claimable, claimed: 0n, intoLiquidity: 0n, liquidityWaits: 0n, liquidityBps: 0n, bufferBps: 0n, shareBps: 1_000n }]]) : undefined;
    render(<SWRConfig value={{ provider: () => new Map() }}><Page /></SWRConfig>); expect((await screen.findByTestId("panel")).textContent).toBe(says);
  });
});
