/** Public journey 22 Dec: /analytics (all markets) showed only a liquidation count; the list a user (and the journey) looks for was on market pages only. */
import { describe, it, expect, vi } from "vitest";
import { render } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/analytics" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null, connected: false }) }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true } }),
  useLeanMarkets: () => ({ items: [], busy: null, loaded: true, addonsError: null, error: null }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: null, quoteDecimals: 6 }),
  useLeanAppFaucet: () => ({}),
}));
const liq = { signature: "LIQSIG1", kind: "unresolved_fill", slab_address: "Hhc999RxsLKQnbraeUvtjKsDwgy8TPQ7jyXKU4Q8qPK3", detail: { op: "Liquidate", portfolios: ["P1"] }, created_at: "2026-12-20T00:00:00Z" };
vi.mock("@/hooks/lean/useLeanIndexer", () => ({
  useIndexerEvents: (f: { kind?: string }) => ({ rows: f.kind === "unresolved_fill" ? [liq] : [], error: null, enabled: true }),
  useIndexerTrades: () => ({ rows: [], error: null, enabled: true }),
}));

import LeanAnalytics from "@/components/lean/app/pages/LeanAnalytics";

describe("/analytics overview", () => {
  it("lists liquidations across all markets", () => {
    const { getAllByTestId } = render(<LeanAnalytics />);
    const rows = getAllByTestId("lean-liquidations-row"); expect(rows.length).toBe(1);
    expect(rows[0]!.querySelector(`a[href="/trade/${liq.slab_address}"]`)).toBeTruthy(); // of which market, and the way there
  });
});
