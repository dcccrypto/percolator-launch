// @vitest-environment happy-dom
/** the wallet's own trades (terminal/Trades): a market that is on no list any more keeps its token's name, and the size and price are counted in its unit */
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";

const old = Keypair.generate().publicKey.toBase58(), lost = Keypair.generate().publicKey.toBase58();
const row = (slab_address: string) => ({ slab_address, side: "long", size: "2000000", price: 1.5, fee: 0, tx_signature: `s${slab_address}`, asset_index: 0, leg_index: 0, is_liquidation: false, created_at: "2026-12-26T01:40:10.000Z", kind: "trade", trader: "me" });
const s = vi.hoisted(() => ({ rows: null as object[] | null }));
vi.mock("@/hooks/lean/useLeanIndexer", () => ({ useIndexerTrades: () => ({ enabled: true, error: null, rows: s.rows ?? [row(old), row(lost)] }) }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanApp: () => ({ addons: { ctx: {}, caps: { tokenMarkets: {} } } }), useLeanMarkets: () => ({ items: [] }), useLeanAccount: () => ({}), useLeanAppFaucet: () => ({}) }));
vi.mock("@/hooks/lean/addons/useMarketNames", () => ({ useOldNames: () => (k: string) => (k === old ? { name: "RAY", mint: "m", unitExp: -9 } : null) }));

import { Trades } from "@/components/lean/app/terminal/Trades";

afterEach(() => { cleanup(); s.rows = null; });
it("named and counted by its token; one that nobody knows shows a dash, never an address or a number in a wrong unit", () => {
  render(<Trades trader="me" limit={10} testid="h" />);
  const [a, b] = screen.getAllByTestId("h-row").map((r) => r.textContent!);
  expect(a).toContain("RAY"); expect(a).toMatch(/2,000/); expect(a).toContain("$0.0015");
  expect(b).toContain("–"); expect(b).not.toContain(lost.slice(0, 4)); expect(b).not.toContain("1.5");
});
it("forced rows: a liquidation says which position it was; a market's end says that, in no buy or sell colour", () => {
  s.rows = [{ ...row(old), tx_signature: "a", is_liquidation: true }, { ...row(old), tx_signature: "b", side: "short", price: null, kind: "wind_down_close" }];
  render(<Trades trader="me" limit={10} testid="h" />);
  const [a, b] = screen.getAllByTestId("h-row");
  expect(a!.textContent).toContain("Liquidated (long)"); expect(b!.textContent).toContain("Closed: the market ended");
  const word = screen.getByText("Closed: the market ended"); expect(word.className).not.toMatch(/text-(long|short)/);
});
