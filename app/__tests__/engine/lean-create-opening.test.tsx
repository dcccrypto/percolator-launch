// @vitest-environment happy-dom
/** ui-relaunch-1224: after a launch the create page goes on to the opening step on the same screen; before, the creator had to find it on another page and the market stayed closed. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import type { MarketItem } from "@/lib/engine/addons/views/read";

const s = vi.hoisted(() => ({ me: null as unknown, items: [] as unknown[], busy: null as string | null, status: null as string | null, error: null as string | null, listError: null as string | null, last: null as unknown }));
const enable = ended();
const market = Keypair.generate().publicKey, id = market.toBase58().slice(0, 6);
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/create" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: s.me, connected: true }) }));
vi.mock("@/hooks/lean/addons/useLauncher", () => ({ useLauncher: () => ({ markets: [], feeds: [], cfg: undefined, gate: null, marks: {}, publishTimes: {}, error: null, busy: false, status: null, pending: null, last: s.last, waiting: null, watchFeed: () => {} }) }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: {}, error: null, addons: { loaded: true, caps: { createMarket: true }, ctx: { dep: { feedRelay: null } }, error: null } }),
  useLeanMarkets: () => ({ items: s.items, busy: s.busy, status: s.status, actionError: s.error, error: s.listError, enableTrading: enable }),
  useLeanAccount: () => ({ actions: { busy: null } }),
}));
import LeanCreate from "@/components/lean/app/pages/LeanCreate";
import { ended } from "./ended";

const item = (stage: string) => ({ address: market, creator: s.me, record: null, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n }, trading: { stage, lpEquity: 0n, rx: { long: 0n, short: 0n }, lpAuth: null } }) as unknown as MarketItem;
beforeEach(() => { s.me = Keypair.generate().publicKey; s.items = [item("no-risk")]; s.busy = s.status = s.error = s.listError = null; s.last = { market: market.toBase58(), session: { creator: s.me, inputs: { feed: { kind: "pyth" } } } }; enable.mockClear(); });
afterEach(cleanup);

describe("/create after a launch", () => {
  it("shows the opening step of the new market, and its button sends exactly that market and the typed liquidity", () => {
    render(<LeanCreate />);
    expect(screen.getByTestId("launcher-panel").textContent).toMatch(/Market created. Add liquidity to open it/);
    expect(screen.getByTestId(`enable-lock-${id}`).textContent).toMatch(/cannot take liquidity out while anyone has an open position/);
    fireEvent.change(screen.getByTestId(`enable-lp-${id}`), { target: { value: "1500" } });
    fireEvent.click(screen.getByTestId(`enable-submit-${id}`));
    expect(enable).toHaveBeenCalledTimes(1);
    const a = enable.mock.calls[0][0] as { market: PublicKey; creator: PublicKey; lpAmount: bigint };
    expect(a.market.equals(market)).toBe(true); expect(a.creator).toBe(s.me); expect(a.lpAmount).toBe(1_500_000_000n);
  });
  it("shows progress and failure of its own press only: another action's old error is not this market's", () => {
    s.error = "Funding update failed."; const h = render(<LeanCreate />);
    expect(screen.queryByTestId("launcher-open-error")).toBeNull();
    fireEvent.click(screen.getByTestId(`enable-submit-${id}`));
    s.error = null; s.busy = "enable trading"; s.status = "Approve in your wallet"; h.rerender(<LeanCreate />);
    expect((screen.getByTestId(`enable-submit-${id}`) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("launcher-open-status").textContent).toBe("Approve in your wallet");
    s.busy = null; s.error = "You declined it."; h.rerender(<LeanCreate />);
    expect(screen.getByTestId("launcher-open-error").textContent).toBe("You declined it.");
  });
  it("another wallet, or none, does not see the finished screen of the first one", () => {
    const h = render(<LeanCreate />); expect(screen.getByTestId("launcher-done")).toBeTruthy();
    const a = s.me;
    for (const next of [null, Keypair.generate().publicKey]) { s.me = next; h.rerender(<LeanCreate />); expect(screen.queryByTestId("launcher-done")).toBeNull(); }
    s.me = a; h.rerender(<LeanCreate />); expect(screen.getByTestId("launcher-done")).toBeTruthy();
  });
  it("says it is open only when the chain says ready; a market not read yet is said so", () => {
    s.items = []; render(<LeanCreate />); expect(screen.getByTestId("launcher-open-wait")).toBeTruthy(); expect(screen.getByTestId("launcher-panel").textContent).not.toMatch(/is open/); cleanup();
    s.listError = "The network is busy."; render(<LeanCreate />); expect(screen.getByTestId("launcher-open-wait").textContent).toMatch(/could not be read just now: The network is busy/); cleanup();
    s.items = [item("ready")]; render(<LeanCreate />);
    expect(screen.getByTestId("launcher-panel").textContent).toMatch(/Your market is open/); expect(screen.queryByTestId("launcher-open-step")).toBeNull();
    expect(screen.getByTestId("launcher-trade").textContent).toBe("Trade it");
  });
});
