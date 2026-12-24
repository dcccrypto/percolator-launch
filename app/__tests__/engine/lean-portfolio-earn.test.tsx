// @vitest-environment happy-dom
/** Portfolio > Earn: a waiting withdrawal is a part of the stake, not money on top of it; "you have not staked" is said only after looking. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";

const s = vi.hoisted(() => ({ cards: undefined as unknown, addons: {} as unknown }));
const me = Keypair.generate().publicKey, market = Keypair.generate().publicKey;
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/portfolio" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: me, connected: true }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/hooks/lean/addons/useBufferTranches", () => ({ useBufferTranches: () => ({ cards: s.cards, error: null }) }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanApp: () => ({ adapter: {}, error: null, addons: s.addons }), useLeanAccount: () => ({ wallet: me, actions: { busy: null }, quoteDecimals: 6 }), useLeanMarkets: () => ({ items: [], loaded: true }) }));
vi.mock("@/components/lean/app/shared", async (o) => ({ ...(await o<typeof import("@/components/lean/app/shared")>()), AccountPanel: () => null, HistoryTable: () => null, PositionsTable: () => null, LiquidationsTable: () => null, useOrderedMarkets: () => ({ items: [], ordered: [], nameOf: () => "M" }) }));
vi.mock("@/components/lean/app/pages/LeanPortfolioParts", () => ({ AccountStats: () => null, useHashTab: () => ["earn", () => {}] }));
import LeanPortfolio from "@/components/lean/app/pages/LeanPortfolio";

const U = 1_000_000n;
const card = (pending: bigint) => ({ address: Keypair.generate().publicKey, problems: [], view: { cfg: { market } }, quote: { books: { seniorShares: 1000n * U, L: { sv: 1000n * U } } }, receipts: [{ address: Keypair.generate().publicKey, receipt: { shares: 100n * U, pending } }] });
beforeEach(() => { s.addons = { ctx: { dep: { bufferTranche: {} } }, loaded: true, error: null }; s.cards = []; });
afterEach(cleanup);

describe("Portfolio > Earn", () => {
  it("a stake of 100 with all of it waiting to be withdrawn is 100, not 200", () => {
    s.cards = [card(0n)]; render(<LeanPortfolio />); const idle = screen.getByTestId("lean-portfolio-stake-row").textContent!; expect(idle).toMatch(/\$100(\.00)?/); cleanup();
    s.cards = [card(100n * U)]; render(<LeanPortfolio />); const waiting = screen.getByTestId("lean-portfolio-stake-row").textContent!;
    expect(waiting).toMatch(/\$100(\.00)?/); expect(waiting).toMatch(/withdrawal waiting/); expect(waiting).not.toMatch(/200/);
  });
  it("says loading, or why it cannot look, before it says there is no stake", () => {
    s.addons = { ctx: null, loaded: false, error: null }; render(<LeanPortfolio />); expect(screen.queryByTestId("lean-portfolio-earn-none")).toBeNull(); expect(screen.getByTestId("lean-portfolio-earn-loading").textContent).toBe("Loading…"); cleanup();
    s.addons = { ctx: null, loaded: true, error: "The network is busy." }; render(<LeanPortfolio />); expect(screen.getByTestId("lean-portfolio-earn-loading").textContent).toBe("The network is busy."); cleanup();
    s.addons = { ctx: { dep: { bufferTranche: {} } }, loaded: true, error: null }; render(<LeanPortfolio />); expect(screen.getByTestId("lean-portfolio-earn-none")).toBeTruthy();
  });
});
