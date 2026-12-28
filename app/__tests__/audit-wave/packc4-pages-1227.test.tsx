/** Third review of pack C, the pages: figures and sentences that were not true when a page said them. The same figures against the real programs: packc4-pages-1227.it.test.ts. Numbers are written out on purpose */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";

const U = 1_000_000n, k58 = () => Keypair.generate().publicKey.toBase58();
const h = vi.hoisted(() => ({ wallet: null as unknown, items: [] as unknown[], rows: undefined as unknown[] | undefined, events: [] as unknown[] }));
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/markets" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null, connected: false }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/hooks/lean/useLeanIndexer", async (o) => ({ ...(await o<object>()), useIndexerEvents: () => ({ enabled: true, rows: h.events, error: null }) }));
vi.mock("@/hooks/lean/addons/useMarketNames", async (o) => ({ ...(await o<object>()), useOldNames: () => () => undefined }));
vi.mock("@/components/lean/app/LeanAppProvider", async (o) => ({
  ...(await o<object>()),
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: null, error: null } }),
  useLeanMarkets: () => ({ items: h.items, busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: h.wallet, quoteDecimals: 6, vault: null, account: null }),
  useLeanAppFaucet: () => ({ enabled: false, checked: true, busy: false, msg: null, claim: async () => {} }),
}));
vi.mock("@/components/lean/app/shared", async (o) => ({ ...(await o<object>()), usePositions: () => ({ rows: h.rows, markets: { items: h.items }, account: { wallet: h.wallet } }) }));
import PositionsBar from "@/components/lean/app/PositionsBar";
import { Result } from "@/components/lean/app/pages/LeanCreatorMarket";
import LeanMarkets from "@/components/lean/app/pages/LeanMarkets";
import { RISK_SECTIONS } from "@/components/lean/app/pages/LeanEarnRiskText";
import { COSTS_MORE, FUNDING_STAYS } from "@/lib/engine/addons/launcher/token-costs";
import { DEAR_BLOCK_LINE, UNLISTED_BLOCK_LINE } from "@/lib/engine/addons/views/user-price";
import { programSentence } from "@/lib/engine/program-errors";
import { Lane, PRICE_OLD_MS, type Socket } from "@/lib/engine/addons/seat/servers";
import { expectedFill } from "@/lib/engine/addons/seat/cost";
import type { LimitsInput } from "@/lib/engine/addons/views/limits";
import { fixtureLimits } from "../engine/addons/limits-fixture";

beforeEach(() => { h.wallet = Keypair.generate().publicKey; h.items = []; h.rows = undefined; h.events = []; });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("3: an order that turns a position round", () => {
  // the pool takes 100 contracts a side at $100: with 70 open there the size cost is 0.80 %, the spread is 0.20 %
  const pool = (held: bigint): LimitsInput => ({ ...fixtureLimits, cfg: { ...fixtureLimits.cfg, rcLong: held * U }, lpSigned: -held * U, taker: { signed: held * U, recSigned: held * U }, market: { ...fixtureLimits.market, oiLong: held * U, oiShort: held * U } });
  it.each([["from nothing: all of it", 0n, 70n, 99_000_000n, 80n], ["30 closed on the way: 70 of 100, 0.56 %", 30n, 100n, 99_240_000n, 56n], ["20 closed on the way: 70 of 90 is 0.6222 %, rounded up", 20n, 90n, 99_170_000n, 63n]] as const)("pays the size cost for the part that opens (%s)", (_n, held, sells, px, crowd) => {
    const c = expectedFill({ limits: pool(held), prices: [], mark: 100n * U, capUsd: null, held: held * U, buys: false, qty: sells * U, feeBps: 10n })!;
    expect(c.px).toBe(px); expect(c.crowdBps).toBe(crowd); expect(c.spreadBps).toBe(20n);
  });
});

describe("4: the creator's page", () => {
  const lp = k58(), launcher = k58(), other = k58(), row = (amount: bigint, detail: object = {}, kind = "collateral_deposit") => ({ kind, subject: lp, amount: `${amount}`, detail });
  const show = (worth: bigint) => { render(<Result sent={[]} pool={worth} worth={worth} lpPortfolio={lp} launcher={launcher} fees={12_800_000n} chart={null} />); return (id: string) => screen.getByTestId(`creator-result-${id}`).textContent; };
  it("\"You put in\" is the creator's own money; the vault's part of the fees is what the vault earned", () => {
    h.events = [row(38_400_000n, { via_cpi: true, parent_program: launcher }), row(20_000n * U)];
    const at = show(20_305_200_000n); expect(at("put")).toBe("$20,000.00"); expect(at("pool")).toBe("+$305.20"); expect(at("net")).toBe("+$318.00");
  });
  it("control: what the owner puts in later counts, also out of a shared wallet's program, and what was taken out", () => {
    h.events = [row(100n * U, {}, "collateral_withdraw"), row(500n * U, { via_cpi: true, parent_program: other }), row(300n * U), row(20_000n * U)];
    const at = show(20_700n * U); expect(at("put")).toBe("$20,800.00"); expect(at("taken")).toBe("$100.00"); expect(at("pool")).toBe("$0.00");
  });
});

describe("10: the price beside a market", () => {
  /** the servers answer at once with a price that they looked at 3.6 s ago; the price IS that moment, so its age can be read off the page */
  async function oldest(n: number, /** what an order reads, or what is shown */ order = true): Promise<number> {
    vi.useFakeTimers(); const born = Date.now(), all: { onopen: (() => void) | null }[] = [], AGE = 3_600;
    const lane = new Lane(["a", "b", "c"], () => { const s = { readyState: 1, onopen: null, onclose: null, onerror: null, onmessage: null as ((e: { data: unknown }) => void) | null, close() {}, send(t: string) { this.onmessage?.({ data: JSON.stringify({ t: "ready", pool: (JSON.parse(t) as { pool: string }).pool, slot: "9", price: `${10_000_000_000 + Date.now() - born - AGE}`, ageMs: AGE, capUsd: "1", minUsd: "1" }) }); } }; all.push(s); return s as unknown as Socket; });
    const pools = Array.from({ length: n }, () => Keypair.generate().publicKey), shut = pools.map((p) => lane.watch(p)); all.forEach((s) => s.onopen!());
    let worst = 0, seen = 0; for (let t = 0; t < 60_000; t += 500) { await vi.advanceTimersByTimeAsync(500); for (const p of pools) { const px = order ? lane.state(p).prices[0] : lane.live(p).px; if (px) { seen++; worst = Math.max(worst, Date.now() - born - Number(px - 10_000_000_000n)); } } }
    shut.forEach((f) => f()); expect(seen).toBeGreaterThan(0); return worst;
  }
  it.each([1, 24, 40, 80])("with %i markets in sight no order reads a price that is 12 s old", async (n) => { expect(PRICE_OLD_MS).toBe(12_000); expect(await oldest(n)).toBeLessThan(12_000); });
  it.each([[1, 12_000], [24, 12_000], [40, 15_000], [80, 22_000]])("with %i in sight none is shown as live once it is %i ms old: more only by what its turn takes longer", async (n, most) => { expect(await oldest(n, false)).toBeLessThan(most); });
});

describe("11: a trader puts one amount in and a close pays to the wallet", () => {
  it("no sentence that a trader reads says withdraw: nothing of that name can be pressed", () => {
    const said = [DEAR_BLOCK_LINE, UNLISTED_BLOCK_LINE, COSTS_MORE, FUNDING_STAYS, programSentence(119), ...RISK_SECTIONS.flatMap((s) => s.items)];
    expect(said.filter((s) => !s)).toEqual([]); expect(said.filter((s) => /withdr|deposit/i.test(s))).toEqual([]);
  });
  it("the list of markets that only close says that closing works and where the money goes", () => {
    const at = Keypair.generate().publicKey; h.items = [{ address: at, label: "AAA", asset: "AAA", markPrice: 100n * U, unitExp: 0, funding: { kind: "none" }, relayCfg: null, limits: null, limitsInput: null, riskCfg: null, position: null, nowSlot: 1n, status: 0, baseListed: true, halted: true }];
    render(<LeanMarkets />); fireEvent.click(screen.getByTestId("lean-markets-filter-paused"));
    const t = screen.getByTestId("lean-markets-paused-note").textContent!; expect(t).toContain("You can still close, and your money then goes to your wallet."); expect(t).not.toMatch(/withdr/i);
  });
});

describe("12: the line of open positions under the header", () => {
  const row = (name: string) => ({ key: k58(), item: null, name, side: "long", notional: 50n * U, pnl: 2n * U, since: { pnl: 2n * U, bps: 100n }, health: { status: "ok" } });
  it("says that a market could not be read, and makes no sum of the rest", () => {
    h.rows = [row("AAA"), row("BBB")]; h.items = [{ address: Keypair.generate().publicKey, walletUnknown: true }]; render(<PositionsBar />);
    expect(screen.getByTestId("positions-bar-unread").textContent).toBe("Some could not be read"); expect(screen.getByTestId("positions-bar-all").textContent).toBe("Your positions2 open"); expect(screen.getAllByTestId("positions-bar-chip")).toHaveLength(2);
  });
  it("control: all read, nothing of the kind is said and the sum is there", () => {
    h.rows = [row("AAA"), row("BBB")]; h.items = [{ address: Keypair.generate().publicKey }]; render(<PositionsBar />);
    expect(screen.queryByTestId("positions-bar-unread")).toBeNull(); expect(screen.getByTestId("positions-bar-all").textContent).toBe("Your positions2 open+$4.00");
  });
});
