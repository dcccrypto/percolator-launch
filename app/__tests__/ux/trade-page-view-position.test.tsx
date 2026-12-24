/**
 * Council ux1209-4038 r3 #4 (F5 / F5b) + #6: the real trade page's mobile order sheet offers "View position" only after a
 * fill it saw (baseline taken once the account read is done AND the wallet + slab are known). Rendered through the page
 * (the hook alone was tested before; reverting the page wiring left every test green).
 */
import { act, render, screen } from "@testing-library/react";
import { Suspense } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PublicKey } from "@solana/web3.js";

const { SLAB, slab, wallet, acct } = vi.hoisted(() => ({
  SLAB: "G2wipz3k28TyVqdKnzpTcEGWkB4bHJXwNrCbi4DVgPez",
  slab: { state: {} as Record<string, unknown> },
  wallet: { pk: null as unknown },
  acct: { size: null as bigint | null, pending: false },
}));

vi.mock("@/components/providers/SlabProvider", () => ({
  SlabProvider: ({ children }: { children: React.ReactNode }) => children,
  useSlabState: () => slab.state,
}));
vi.mock("@/components/providers/UsdToggleProvider", () => ({ UsdToggleProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock("@/hooks/useLivePrice", async (orig) => ({ ...(await orig<object>()), useLivePriceHasData: () => true, livePriceJsonFetcher: () => new Promise(() => {}) }));
vi.mock("@/hooks/useWalletCompat", async (orig) => ({ ...(await orig<object>()), useWalletCompat: () => ({ publicKey: wallet.pk, connected: !!wallet.pk }) }));
vi.mock("@/hooks/useUserAccount", () => ({
  useUserAccount: () => (acct.size === null ? null : { account: { positionSize: acct.size } }),
  useUserAccountScanPending: () => acct.pending,
}));
vi.mock("@/hooks/useIsLargeScreen", () => ({ useIsLargeScreen: () => false }));
vi.mock("@/components/trade/ChartSwitch", () => ({ ChartSwitch: () => null }));
vi.mock("@/components/trade/AnalyticsDock", () => ({ AnalyticsDock: () => null }));
vi.mock("@/components/trade/ResolvedClaimPanel", () => ({ ResolvedClaimPanel: () => null }));
vi.mock("react", async (orig) => ({ ...(await orig<typeof import("react")>()), use: () => ({ slab: SLAB }) }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));
const stub = (id: string) => () => <div data-testid={id} />;
vi.mock("@/components/trade/OrderTicket", () => ({ OrderTicket: stub("parts-order-ticket") }));
vi.mock("@/components/trade/PositionsDock", () => ({ PositionsDock: stub("parts-positions-dock") }));
vi.mock("@/components/trade/MarketInfoBar", () => ({ MarketInfoBar: stub("parts-market-bar") }));
vi.mock("@/components/limits/MarketLimitsStrip", () => ({ MarketLimitsStrip: () => null }));
vi.mock("@/components/market/MarketHealthBadges", () => ({ MarketHeaderStatus: () => null, TradeMarketHealthBanner: () => null }));
vi.mock("@/components/trade/MultiAssetNotice", () => ({ MultiAssetNotice: () => null }));
vi.mock("@/components/trade/MobileTradeBand", () => ({
  MobileTradeBand: ({ onOpen }: { onOpen: () => void }) => <button data-testid="open-sheet" onClick={onOpen}>Trade</button>,
}));

const WALLET = new PublicKey("B9X6rCaUNzJFvv2SMyVANEfRuVrVMCMny77ipnFfKnRf");
const loaded = (raw: Uint8Array | null) => ({ engine: null, config: { collateralMint: new PublicKey("11111111111111111111111111111111") }, header: null, raw, loading: false, error: null, layoutUnsupported: false });

let view: ReturnType<typeof render>;
async function mountPage() {
  const { default: TradePage } = await import("@/app/trade/[slab]/RustPage");
  const params = Promise.resolve({ slab: SLAB });
  await act(async () => { view = render(<Suspense fallback={null}><TradePage params={params} /></Suspense>); });
  await screen.findByTestId("parts-order-ticket", {}, { timeout: 5000 });
}
async function rerenderPage() {
  const { default: TradePage } = await import("@/app/trade/[slab]/RustPage");
  const params = Promise.resolve({ slab: SLAB });
  await act(async () => { view.rerender(<Suspense fallback={null}><TradePage params={params} /></Suspense>); });
}
const openSheet = async () => { await act(async () => { screen.getByTestId("open-sheet").click(); }); };
const viewPosition = () => screen.queryByTestId("sheet-view-position");

beforeEach(() => {
  vi.resetModules();
  slab.state = loaded(new Uint8Array(8));
  wallet.pk = WALLET;
  acct.size = 0n;
  acct.pending = false;
});

describe("trade page mobile sheet: View position", () => {
  it("a fill seen while the sheet is open shows 'View position' in the sheet header", async () => {
    await mountPage();
    await openSheet();
    expect(viewPosition()).toBeNull();
    acct.size = 5n; await rerenderPage();
    expect(viewPosition()?.textContent).toMatch(/View position/);
  });

  it("a position that finishes loading after the sheet opened (account scan pending) is not a fill", async () => {
    acct.size = null; acct.pending = true;
    await mountPage();
    await openSheet();
    acct.size = 5n; acct.pending = false; await rerenderPage();
    expect(viewPosition()).toBeNull();
  });

  it("r3 #6: opened before the wallet is known, a pre-existing position that appears later is not a fill", async () => {
    wallet.pk = null; acct.size = null;
    await mountPage();
    await openSheet();
    wallet.pk = WALLET; acct.size = 5n; await rerenderPage();
    expect(viewPosition()).toBeNull();
  });

  it("r3 #6: opened before the slab bytes are known, a pre-existing position that appears later is not a fill", async () => {
    slab.state = loaded(null); acct.size = null;
    await mountPage();
    await openSheet();
    slab.state = loaded(new Uint8Array(8)); acct.size = 5n; await rerenderPage();
    expect(viewPosition()).toBeNull();
  });
});
