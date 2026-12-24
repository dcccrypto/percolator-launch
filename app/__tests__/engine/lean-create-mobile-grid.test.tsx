// @vitest-environment happy-dom
/**
 * ui-polish-1223: on a 390 px phone /create scrolled sideways (+256 px): a grid with no column template below its breakpoint took its content's width.
 * Every grid of the launch page must start at one minmax(0,1fr) column (or have none below sm). happy-dom has no layout, so this pins the classes; the
 * pixel check is the page walk on the deployed app.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";

const w = vi.hoisted(() => ({ visitor: false }));
const L = {
  markets: [], feeds: [{ label: "BTC / USD", symbol: "BTC", feed: Keypair.generate().publicKey, feedType: 0, feedId: Buffer.alloc(32, 1), shard: 0 }],
  cfg: { minTradeFeeBps: 0n, protocolBps: 1000n, bufferBps: 1000n, lpBps: 1000n }, gate: null, marks: { BTC: 100_000_000_000n }, publishTimes: { BTC: Math.floor(Date.now() / 1000) },
  error: null, busy: false, status: null, pending: null, last: null, waiting: null, watchFeed: () => {},
};
vi.mock("@/hooks/lean/addons/useLauncher", () => ({ useLauncher: () => L }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: w.visitor ? null : Keypair.generate().publicKey }) }));
import { CreateMarketPanel } from "@/components/lean/addons/CreateMarketPanel";
afterEach(cleanup);

describe("/create layout on a phone", () => {
  it("the dials stack in one column below sm, and no grid asks for more than one column there", () => {
    const { container } = render(<CreateMarketPanel ctx={{ dep: { feedRelay: null } } as never} />);
    expect(screen.getByTestId("launcher-dials").className).toMatch(/(^|\s)grid-cols-1(\s|$)/);
    for (const g of container.querySelectorAll<HTMLElement>(".grid")) expect(g.className).not.toMatch(/(^|\s)grid-cols-([2-9]|\[)/);
  });
});

describe("/create says what a creator must know before paying", () => {
  const panel = () => <CreateMarketPanel ctx={{ dep: { feedRelay: null } } as never} />;
  it("the page says that launching puts the creator's liquidity in, when it can come back, and that the creator cannot halt the market", () => {
    render(panel());
    expect(screen.getByTestId("launcher-cost").textContent).toMatch(/You put in\s*1,000 USDC/);
    expect(screen.getByTestId("launcher-lock").textContent).toMatch(/take your liquidity back whenever nobody has an open position.*all of it stays in, with no time limit/);
    expect(screen.getByTestId("launcher-know").textContent).toMatch(/cannot pause or halt/);
    expect(screen.queryByTestId("launcher-next")).toBeNull(); // nothing is left to add after the launch
  });
  it("a stale price feed is said in words", () => {
    const at = L.publishTimes.BTC; render(panel()); expect(screen.queryByTestId("launcher-stale-feed")).toBeNull(); cleanup();
    L.publishTimes.BTC = at - 86_400; render(panel()); expect(screen.getByTestId("launcher-stale-feed").textContent).toMatch(/stale/); L.publishTimes.BTC = at;
  });
  it("a page left open without a wallet does not call a feed stale because the page itself is old; with a wallet the real age counts", () => {
    const at = L.publishTimes.BTC, l = L as { readAt?: number };
    L.publishTimes.BTC = at - 3_600; l.readAt = at - 3_590;
    try {
      w.visitor = true; render(panel()); expect(screen.queryByTestId("launcher-stale-feed")).toBeNull(); cleanup();
      w.visitor = false; render(panel()); expect(screen.getByTestId("launcher-stale-feed")).toBeTruthy();
    } finally { w.visitor = false; L.publishTimes.BTC = at; delete l.readAt; }
  });
  it("a stopped launch has one way on: Finish launch, and no Finish opening beside it for the same market", () => {
    const l = L as { pending: unknown }, market = Keypair.generate().publicKey, row = { market, record: Keypair.generate().publicKey, name: "BTC-PERP" };
    const show = () => render(<CreateMarketPanel ctx={{ dep: { feedRelay: null } } as never} unfinished={[row]} />);
    show(); expect(screen.getByTestId("launcher-finish-opening")).toBeTruthy(); cleanup();
    l.pending = { inputs: { feed: { kind: "pyth", symbol: "SOL" }, imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n }, done: [true, false], market: { publicKey: market } };
    show(); l.pending = null;
    expect(screen.getByTestId("launcher-resume")).toBeTruthy(); expect(screen.queryByTestId("launcher-finish-opening")).toBeNull();
  });
  it("an unfinished launch: finishing it is the main button, a different market is the small one", () => {
    const l = L as { pending: unknown }; l.pending = { inputs: { feed: { kind: "pyth", symbol: "SOL" }, imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n }, done: [true, false] };
    render(panel()); l.pending = null;
    const [finish, other] = [screen.getByTestId("launcher-resume"), screen.getByTestId("launcher-submit")];
    expect(finish.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(finish.textContent).toBe("Finish launch: SOL"); expect(other.textContent).toBe("Launch a different market instead");
  });
});
