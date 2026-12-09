import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Source-wiring checks for the OrderTicket pending row and the two-tx refresh path (council r1 findings 1, 5, 6).
const src = (p: string) => readFileSync(join(__dirname, "..", "..", p), "utf8");

describe("pending-row wiring", () => {
  it("OrderTicket routes both onConfirming sites through markOrderSent (owner-scoped, mounted-only)", () => {
    const s = src("components/trade/OrderTicket.tsx");
    expect(s.match(/onConfirming: \(\) => markOrderSent\(direction\)/g)?.length).toBe(2);
    expect(s).not.toMatch(/onConfirming: \(\) => \{ setTradePhase\("pending"\); setPendingFill/);
    expect(s).toMatch(/if \(!ticketMountedRef\.current\) return;/);
    expect(s).toMatch(/clearPendingFill\(slabAddress, pendingOwnerRef\.current\)/);
  });

  it("OrderTicket prewarm requires a connected, non-mock signing wallet", () => {
    const s = src("components/trade/OrderTicket.tsx");
    expect(s).toMatch(/if \(mockMode \|\| !walletConnected \|\| !connectedWallet\) return;/);
  });

  it("two-tx refresh txs report onRefreshConfirming (button 'Confirming…', no row), the order reports onConfirming: both hooks wrap it in the re-sign tracker", () => {
    for (const f of ["hooks/useTrade.ts", "hooks/useFirstTrade.ts"]) {
      const s = src(f);
      expect(s, f).toMatch(/onProgress: resign\.progress\(orderSentProgress\(kind, (params|p)\.onConfirming, (params|p)\.onRefreshConfirming\)\)/);
      expect(s, f).toMatch(/resign\.beforeSend\(\)/);
    }
    const t = src("components/trade/OrderTicket.tsx");
    expect(t.match(/onRefreshConfirming: markRefreshing/g)?.length).toBe(2);
  });
});
