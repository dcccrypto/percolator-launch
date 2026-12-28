// @vitest-environment happy-dom
import { afterEach, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { LookMarket } from "@/components/lean/app/trade/LookMarket";
import { marketGroup } from "@/lib/engine/addons/views/market-order";
import type { MarketItem } from "@/lib/engine/addons/views/read";

afterEach(cleanup);
const item = (o: object = {}) => ({ address: Keypair.generate().publicKey, label: "RAY", asset: "RAY", unitExp: 0, markPrice: 1_400_000n, status: 0, funding: { kind: "none" }, trading: { stage: "ready" }, position: null, ...o }) as unknown as MarketItem;
const show = (it: MarketItem, wallet: boolean) => { cleanup(); render(<LookMarket it={it} name="RAY" m={{ isEarly: true, earlyAt: Date.now() - 60_000 }} wallet={wallet} />); };
it("without live figures: the last known price and its age, no order; that a position goes on is said to a wallet, and not where the market has ended", () => {
  const live = item(), ended = item({ status: 2 }); expect([marketGroup(live), marketGroup(ended)]).toEqual(["live", "ended"]);
  show(live, true); expect(screen.getByTestId("lean-updating").textContent).toMatch(/ago/); expect(screen.getByTestId("lean-look-held").textContent).toMatch(/be liquidated/); expect(screen.queryAllByRole("button")).toHaveLength(0);
  show(live, false); expect(screen.queryByTestId("lean-look-held")).toBeNull();
  show(ended, true); expect(screen.queryByTestId("lean-look-held")).toBeNull(); expect(screen.getByTestId("lean-look-no-orders")).toBeTruthy();
});
