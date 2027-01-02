// @vitest-environment happy-dom
/** ui-polish-1223: /trade Market info says where the price comes from and, on a long-tail (smoothed) market, the actual smoothing numbers. */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { tradingStateOf, RX_DEPOSIT } from "@/lib/engine/addons/views/enable";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import { priceSourceLine, smoothingLine } from "@/lib/engine/addons/views/price-source";
import { fixtureLimits } from "./addons/limits-fixture";

const U = 1_000_000n;
const me = Keypair.generate().publicKey;
const addr = new PublicKey("11111111111111111111111111111112");
const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 100n << 16n | 100n << 32n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
const relay = (o: object = {}) => ({ mode: 1, version: 3, fundCarry: 0n, carrySign: 0, halt: 0, multBps: 10_000n, minFundDt: 0n, cumFundE6: 0n, crankCount: 0n, lastPushSlot: 0n, ...o }) as unknown as RelayCfg;
const ready = tradingStateOf({ cfg: { rxLong: Keypair.generate().publicKey, rxShort: Keypair.generate().publicKey, lpAuth: me }, lpEquity: 1000n * U, rx: { long: RX_DEPOSIT, short: RX_DEPOSIT } });
const mk = (r: RelayCfg, smoothed: boolean, asset: string | null = "SOL"): MarketItem => ({
  address: addr, label: "M", markPrice: 100n * U, funding: fundingView(r, fm, 1040n), relayCfg: PublicKey.default, limits: null, limitsInput: fixtureLimits,
  riskCfg: PublicKey.default, position: null, nowSlot: 1040n, creator: me, trading: ready, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n }, asset, smoothed, priceSource: asset ? `the ${asset} pool` : undefined,
});
const state: { item: MarketItem } = { item: mk(relay(), false) };

vi.mock("next/navigation", () => ({ useParams: () => ({ slab: addr.toBase58() }), useRouter: () => ({ push: () => {} }), usePathname: () => "/trade" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null, connected: false }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: null, error: null } }),
  useLeanMarkets: () => ({ items: [state.item], busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null }),
  useLeanAccount: () => ({ wallet: null, quoteDecimals: 6 }),
}));
vi.mock("@/components/lean/app/shared", async (orig) => {
  const real = await orig<typeof import("@/components/lean/app/shared")>();
  const Stub = (id: string) => () => <div data-testid={id} />;
  return { ...real, HistoryTable: Stub("stub-history"), LiquidationsTable: Stub("stub-liq"), PositionsTable: Stub("stub-positions") };
});
import LeanTrade from "@/components/lean/app/pages/LeanTrade";
afterEach(cleanup);

describe("price source and smoothing lines", () => {
  it("smoothingLine states the real numbers (alpha 50%, max deviation 5%) and nothing when unsmoothed", () => {
    const s = smoothingLine(mk(relay({ ewmaAlphaBps: 5000n, ewmaMaxDevBps: 500n }), true));
    expect(s).toContain("within 5% of the current mark");
    expect(s).toContain("moves 50% of the way");
    expect(s).toContain("lag a fast move");
    expect(s).toContain("so a short spike moves it only part of the way."); expect(s).not.toContain("cannot liquidate");
    expect(smoothingLine(mk(relay({ ewmaAlphaBps: 2550n, ewmaMaxDevBps: 125n }), true))).toContain("within 1.25% of the current mark");
    const noClamp = smoothingLine(mk(relay({ ewmaAlphaBps: 5000n, ewmaMaxDevBps: 0n }), true))!;
    expect(noClamp).not.toContain("held to within");
    expect(noClamp).toContain("moves 50% of the way");
    expect(smoothingLine(mk(relay({ ewmaAlphaBps: 5000n }), true))).not.toContain("held to within");
    expect(smoothingLine(mk(relay({ ewmaAlphaBps: 0n, ewmaMaxDevBps: 500n }), false))).toBeNull();
    expect(smoothingLine(mk(relay(), false))).toBeNull();
  });
  it("priceSourceLine says what the list read found, and nothing where it found nothing", () => {
    expect(priceSourceLine({ priceSource: "the token's own pool, read by the price servers" })).toBe("Price source: the token's own pool, read by the price servers.");
    expect(priceSourceLine(mk(relay(), false, null))).toBeNull();
  });
});

describe("/trade Market info", () => {
  it("a smoothed market shows the source and the smoothing numbers", () => {
    state.item = mk(relay({ ewmaAlphaBps: 5000n, ewmaMaxDevBps: 500n }), true);
    render(<LeanTrade market={addr.toBase58()} />);
    expect(screen.getByTestId("lean-price-source").textContent).toContain("Price source: the SOL pool.");
    expect(screen.getByTestId("lean-smoothing").textContent).toContain("moves 50% of the way");
  });
  it("a major (not smoothed) shows the source and no smoothing line", () => {
    state.item = mk(relay(), false, "BTC");
    render(<LeanTrade market={addr.toBase58()} />);
    expect(screen.getByTestId("lean-price-source").textContent).toContain("Price source: the BTC pool.");
    expect(screen.queryByTestId("lean-smoothing")).toBeNull();
  });
  it("a token's market says what the look at its pool finds and what not; one that is held or was let in by name has a sentence of its own, a market without a token none", () => {
    const line = (o: Partial<MarketItem>) => { state.item = { ...mk(relay(), false), ...o }; render(<LeanTrade market={addr.toBase58()} />); const t = screen.queryByTestId("lean-pool-look")?.textContent ?? null; cleanup(); return t; }, tokenPrice = {} as NonNullable<MarketItem["tokenPrice"]>;
    expect(line({ tokenPrice })).toMatch(/no single owner, and no three together.*several wallets is not found.*push the price\.$/);
    expect(line({ tokenPrice, held: true })).toBeNull(); expect(line({ tokenPrice, oneOwner: true })).toBeNull(); expect(line({})).toBeNull();
  });
});
