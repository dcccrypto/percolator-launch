// @vitest-environment happy-dom
/** Figures on the pages against what the programs do (review of 27 Dec, round 6). The same against the real programs: r6-figures-1227.it.test.ts. Numbers are written out on purpose */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SIDE, STATUS, claimable, type Market, type Portfolio } from "@percolator/lean";

const U = 1_000_000n, key = () => Keypair.generate().publicKey, me = key();
const h = vi.hoisted(() => ({ items: [] as unknown[], stakes: [] as unknown[], funds: [] as unknown[], earnings: new Map<string, unknown>(), events: [] as unknown[] }));
const ctx = { conn: { getSlot: async () => 0, getMultipleAccountsInfo: async (ks: unknown[]) => ks.map(() => null) }, dep: { risk: { program: PublicKey.default }, launcher: { program: PublicKey.default } }, lean: { deployment: { dex: key(), programs: {} } } };
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/stake" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: me, connected: true }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/my-money", () => ({ readBuffers: async () => h.stakes, readLeft: async () => ({ left: [], unread: 0 }) }));
vi.mock("@/lib/engine/addons/views/stake", async (o) => ({ ...(await o<object>()), readFunds: async () => ({ funds: h.funds, unread: 0 }) }));
vi.mock("@/lib/engine/addons/views/market-names", async (o) => ({ ...(await o<object>()), namesOf: async () => new Map() }));
vi.mock("@/lib/engine/addons/launcher/earnings", async (o) => ({ ...(await o<object>()), readEarnings: async () => h.earnings }));
vi.mock("@/hooks/lean/useLeanIndexer", async (o) => ({ ...(await o<object>()), useIndexerTrades: () => ({ rows: [], error: null, enabled: true }), useIndexerEvents: () => ({ rows: h.events, error: null, enabled: true }) }));
vi.mock("@/hooks/lean/addons/useLivePrice", async (o) => ({ ...(await o<object>()), useLivePrices: () => () => null }));
vi.mock("@/components/lean/app/LeanAppProvider", async (o) => ({
  ...(await o<object>()),
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx, error: null } }),
  useLeanMarkets: () => ({ items: h.items, busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null, refresh: async () => {} }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: me, tokenBalance: 0n, error: null, quoteDecimals: 6, account: null, refresh: async () => {} }),
  useLeanAppFaucet: () => ({ enabled: false, checked: true }),
}));

import { Result } from "@/components/lean/app/pages/LeanCreatorMarket";
import LeanStake from "@/components/lean/app/pages/LeanStake";
import { MarketInfo } from "@/components/lean/app/trade/MarketInfo";
import { MarketEarnings } from "@/components/lean/addons/CreatorEarnings";
import { usedPct } from "@/components/lean/app/PositionCells";
import { usePortfolio } from "@/hooks/lean/addons/usePortfolio";
import { underLine } from "@/hooks/lean/addons/useClosedUnder";
import { LeanAdapter } from "@/lib/engine/lean";
import { liqPriceCell } from "@/lib/engine/leg-health-copy";
import { tokenPxText } from "@/lib/engine/per-token";
import { limitsView } from "@/lib/engine/addons/views/limits";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "../engine/addons/limits-fixture";

beforeEach(() => { vi.stubGlobal("fetch", async () => new Response("{}")); Object.assign(h, { items: [], stakes: [], funds: [], earnings: new Map(), events: [] }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const fresh = (x: React.ReactNode) => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{x}</SWRConfig>), text = (id: string) => screen.getByTestId(id).textContent;
/** a token's market with 10 % and 20 % */
const token = (o: object = {}): MarketItem => ({ address: key(), label: "WIF", asset: "WIF", markPrice: 100n * U, bySeat: true, funding: { kind: "none" }, riskCfg: key(), position: null, status: 0, nowSlot: 10n, limitsInput: null, limits: null, creator: me, lpAuth: me, record: key(), trading: { stage: "ready", lpEquity: 1_000n * U, lpAuth: me },
  margins: { imBps: 2_000n, mmBps: 1_000n, tradeFeeBps: 10n, maxMoveBps: 90n }, ...o }) as unknown as MarketItem;

describe("3: the vault's part of the fees that is not paid in yet", () => {
  const lp = key().toBase58(), launcher = key().toBase58(), paid = (amount: bigint, detail: object = {}) => ({ kind: "collateral_deposit", subject: lp, amount: `${amount}`, detail });
  it.each([["before the payout", 0n, 15_360_000n], ["after it", 15_360_000n, 0n]] as const)("is in the creator's net once: %s", (_n, went, waits) => {
    h.events = [paid(20_000n * U), ...(went ? [paid(went, { via_cpi: true, parent_program: launcher })] : [])];
    fresh(<Result sent={[]} pool={20_108n * U + went} worth={20_108n * U + went} lpPortfolio={lp} launcher={launcher} fees={3_840_000n} waits={waits} />);
    expect(text("creator-result-net")).toBe("+$127.20"); expect(text("creator-result-put")).toBe("$20,000.00"); if (waits) expect(text("creator-result-waits")).toBe("$15.36"); else expect(screen.queryByTestId("creator-result-waits")).toBeNull();
  });
  const Sum = () => { const p = usePortfolio(); return <p data-testid="sum">{String(p.inMarkets)}</p>; };
  const fees = (it: MarketItem, creator = me) => new Map([[it.address.toBase58(), { market: it.address, record: it.record, creator, claimable: 4n * U, claimed: 9n * U, liquidityWaits: 15n * U }]]);
  it("is in the portfolio's \"In my markets\", for whoever owns the vault", async () => {
    const a = token(); h.items = [a]; h.earnings = fees(a); const one = fresh(<Sum />); await waitFor(() => expect(text("sum")).toBe(String(1_019n * U))); one.unmount();
    const b = token({ creator: key() }); h.items = [b]; h.earnings = fees(b, key()); const two = fresh(<Sum />); await waitFor(() => expect(text("sum")).toBe(String(1_015n * U))); two.unmount();
    const c = token({ lpAuth: key() }); h.items = [c]; h.earnings = fees(c); fresh(<Sum />); await waitFor(() => expect(text("sum")).toBe(String(4n * U)));
  });
});

describe("4, 5: the margins of a market", () => {
  const show = (it: MarketItem) => { fresh(<MarketInfo it={it} m={{ busy: null } as never} />); return { all: document.body.textContent!, line: text("info-protection")! }; };
  it("to open: what the leverage in force asks for, not Core's own floor", () => { const x = fixtureLimits; expect(show(token({ limitsInput: x, limits: limitsView(x) })).all).toContain("50.00% / 12.50%"); });
  it("to open: a market whose vault is not read does not name Core's floor", () => { expect(show(token()).all).toContain("– / 12.50%"); });
  it("to keep: a token's market closes at 12.5 %, also while its vault is not read; one on a public price at Core's line", () => {
    expect(show(token()).line).toContain("under 12.50% of its size"); cleanup();
    expect(show(token({ margins: { imBps: 2_000n, mmBps: 1_000n, tradeFeeBps: 10n, maxMoveBps: 50n } })).line).toContain("under 10.00% of its size");
  });
  it("the sentence of a position that somebody closed names the same line", () => {
    const u = { two: false, forced: false, px: 90n * U, qty: U, fee: 0n, left: 0n, sig: "s", at: 0 } as never, said = (it: MarketItem) => underLine(it, u, 1n);
    expect(said(token())).toBe(said(token({ limitsInput: { ...fixtureLimits, book: { loss: 0n, closeWinners: false } } }))); expect(said(token())).toMatch(/12\.50?\s?%/);
  });
});

describe("6, 7: health and liquidation price", () => {
  const of = (equity: bigint, liquidatable = false) => usedPct({ equity, maintenance: 100n * U, liquidatable });
  it("100 % is said only of a position that can be liquidated", () => { expect([of(100_500_000n), of(100_000_001n), of(200n * U), of(100_500_000n, true), of(99n * U, true)]).toEqual([99, 99, 50, 100, 100]); });
  it.each([276_391_100n, 74_741_100n, 238_748n, 12n])("a price reads as the entry beside it does (%s)", (px) => {
    const leg = { status: "ok", side: "long", liquidatable: false, liqPrice: px, liqDistanceBps: 100n } as never; for (const per of [1n, 1_000n] as const) expect(liqPriceCell(leg, per).main).toBe(tokenPxText(px, per));
  });
  it("in digits", () => { expect(liqPriceCell({ status: "ok", side: "long", liquidatable: false, liqPrice: 276_391_100n, liqDistanceBps: null } as never).main).toBe("$276.3911"); });
});

describe("8: a gain in a market that is settled", () => {
  const at = key(), leg = { index: 0, side: SIDE.FLAT, sideName: "flat", marketId: 1n, market: at, rawBasis: 0n, entryK: 0n, posPnl: 200n * U, cachedMm: 0n, cachedIm: 0n, lockedMm: 0n };
  const p = { owner: me, dex: key(), capital: 900n * U, totalLockedMm: 0n, totalMm: 0n, totalIm: 0n, legs: [leg] } as unknown as Portfolio;
  const say = (m: object) => LeanAdapter.prototype.accountOf.call({ client: { symbolOf: () => null }, deployment: { programs: {} } }, key(), p, new Map([[at.toBase58(), { marketId: 1n, resolvedNum: 1n, resolvedDen: 2n, ...m } as unknown as Market]]), 1n);
  it("counts as what the claim pays", () => {
    const m = { resolvedNum: 1n, resolvedDen: 2n }; expect(say({ status: STATUS.RESOLVED }).equity).toBe(1_000n * U); expect(say({ status: STATUS.RESOLVED }).bookedFlat).toBe(claimable(m, 200n * U));
    expect(say({ status: STATUS.ACTIVE }).equity).toBe(1_100n * U); expect(say({ status: STATUS.WINDDOWN }).equity).toBe(1_100n * U); expect(say({ status: STATUS.RESOLVED, resolvedNum: 1n, resolvedDen: 1n }).equity).toBe(1_100n * U);
  });
});

describe("9, 10, 13: the Stake page", () => {
  const market = key(), pool = (money: bigint) => ({ market, money, cash: money, slot: 100n, withdrawDelaySlots: 1_000n, cooldownSlots: 6_000n, pool: { totalShares: 1_000n * U } });
  const stake = (request: object | null) => ({ address: key(), receipt: { shares: 500n * U, pendingWithdrawShares: 0n }, pool: pool(1_020n * U), worth: 510n * U, cooldownUntil: 0n, request });
  const show = async (o: { request?: object | null; share?: bigint; delay?: bigint; cool?: bigint }) => {
    h.items = [{ ...token(), address: market }]; h.stakes = [stake(o.request ?? null)]; h.funds = [{ market, money: 1_020n * U, shareBps: o.share ?? 1_250n, payer: null, withdrawDelaySlots: o.delay ?? 1_000n, cooldownSlots: o.cool ?? 6_000n, shut: null }];
    fresh(<LeanStake />); await waitFor(() => expect(text("fund-mine")).not.toBe("…"));
  };
  it("a stake is worth what will be paid while its withdrawal waits, the same in both places, and says what stays behind", async () => {
    await show({ request: { shares: 500n * U, most: 500n * U, unlockSlot: 1_100n } }); expect(text("fund-mine")).toBe("$500.00"); expect(text("buffer-worth")).toContain("$500.00"); expect(text("buffer-gain")).toContain("$10.00"); cleanup();
    await show({ request: null }); expect(text("fund-mine")).toBe("$510.00"); expect(text("buffer-worth")).toContain("$510.00"); expect(screen.queryByTestId("buffer-gain")).toBeNull(); cleanup();
    // half of it is asked for: only that half is capped. And after a loss the cap is above the worth
    await show({ request: { shares: 250n * U, most: 250n * U, unlockSlot: 1_100n } }); expect(text("fund-mine")).toBe("$505.00"); cleanup();
    await show({ request: { shares: 500n * U, most: 600n * U, unlockSlot: 1_100n } }); expect(text("fund-mine")).toBe("$510.00");
  });
  it("a fund with less than a cent stands behind a press, unless this wallet has something in it; where every fund is like that they all stand in the list", async () => {
    const [big, used, own] = [market, key(), key()], fund = (m: PublicKey, money: bigint) => ({ market: m, money, shareBps: 1_600n, payer: null, withdrawDelaySlots: 1_000n, cooldownSlots: 0n, shut: null }), listed = () => screen.queryAllByTestId("fund-row").map((r) => r.dataset.market);
    h.items = [big, used, own].map((address) => ({ ...token(), address })); h.funds = [fund(big, 200n * U), fund(used, 9_999n), fund(own, 9_998n)];
    h.stakes = [{ ...stake(null), pool: { ...pool(9_998n), market: own }, worth: 5_000n }];
    fresh(<LeanStake />); await waitFor(() => expect(listed()).toEqual([big, own].map(String))); expect(text("fund-small")).toBe("Show 1 fund with less than $0.01");
    fireEvent.click(screen.getByTestId("fund-small")); expect(listed()).toEqual([big, used, own].map(String)); expect(text("fund-small")).toBe("Hide 1 fund with less than $0.01"); fireEvent.click(screen.getByTestId("fund-small")); expect(listed()).toHaveLength(2); cleanup();
    h.funds = [fund(used, 9_999n)]; h.stakes = []; fresh(<LeanStake />); await waitFor(() => expect(listed()).toEqual([String(used)])); expect(screen.queryByTestId("fund-small")).toBeNull();
  });
  it("\"Withdraw takes\" is the longer of the two times", async () => {
    await show({}); const cool = text("fund-wait"); cleanup(); await show({ delay: 6_000n, cool: 0n }); expect(text("fund-wait")).toBe(cool); cleanup(); await show({ delay: 1_000n, cool: 0n }); expect(text("fund-wait")).not.toBe(cool);
  });
  it("a share of 12.5 % is said so", async () => { await show({}); expect(text("fund-share")).toBe("12.5%"); cleanup(); await show({ share: 2_000n }); expect(text("fund-share")).toBe("20%"); });
});

describe("12: the first claim", () => {
  it("names what three token accounts cost: 3 × (165 + 128) bytes × 5,080 lamports", () => {
    fresh(<MarketEarnings e={{ market: key(), claimable: U, claimed: 0n, shareBps: 1_000n, liquidityBps: 0n, intoLiquidity: 0n, liquidityWaits: 0n, bufferBps: 0n } as never} c={{ busy: null, said: null, claim: async () => {} }} />);
    screen.getAllByRole("button").forEach((b) => { if (b.getAttribute("data-testid")?.startsWith("earnings-claim-") !== true) b.click(); });
    return waitFor(() => expect(document.body.textContent).toContain("up to 0.0045 SOL (up to three token accounts)"));
  });
});
