import { describe, it, expect, vi } from "vitest";
import React from "react";
import { render, screen } from "@testing-library/react";

let mockSlab = "%ZZ";

vi.mock("next/navigation", () => ({
  useParams: () => ({ slab: mockSlab }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => `/trade/${mockSlab}`,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/hooks/useWalletCompat", () => ({
  useWalletCompat: () => ({ publicKey: null }),
}));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ error: null, adapter: {}, addons: { ctx: null, loaded: true, caps: {} } }),
  useLeanAccount: () => ({ wallet: null, account: null, actions: { busy: null }, refresh: async () => {} }),
  useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }),
}));
vi.mock("@/components/lean/app/shared", () => ({
  AccountPanel: () => null,
  HistoryTable: () => null,
  LiquidationsTable: () => null,
  PositionsTable: () => null,
  usePositions: () => ({ rows: [] }),
  isCreator: () => false,
  walletUnread: () => false,
  maxLevText: () => "5x",
  useMarketNames: () => ({}),
  useOrderedMarkets: () => ({ items: [], ordered: [], isEarly: false, busy: null, refresh: async () => {}, nameOf: () => "" }),
}));
vi.mock("@/hooks/lean/addons/useSeat", () => ({
  useSeat: () => ({ view: undefined, lane: { away: false, prices: [], slot: null, alive: 0, capUsd: null, minUsd: null }, busy: null }),
}));
vi.mock("@/hooks/lean/addons/useLivePrice", () => ({
  useLivePrices: () => () => undefined,
}));
vi.mock("@/hooks/lean/useTypedAmount", () => ({
  useChoice: () => ["long", () => {}],
  useTypedAmount: () => ({ text: null, usd: false, locked: false, resting: false, type: () => {}, convert: () => {}, sending: () => () => {} }),
  useTypedOwner: () => null,
  useCarry: () => {},
}));

import LeanTrade from "@/components/lean/app/pages/LeanTrade";

describe("Idea #14: Malformed percent-encoding in /trade/[slab] crashes LeanTrade with unhandled URIError", () => {
  it("14-repro: params.slab='%ZZ' (from /trade/%25ZZ) renders 'That is not a market address.' without throwing URIError", () => {
    mockSlab = "%ZZ";
    expect(() => render(React.createElement(LeanTrade))).not.toThrow();
    expect(screen.getByTestId("lean-trade-bad-address")).toBeTruthy();
  });

  it("14-control: invalid non-base58 params.slab='not-a-key' renders 'That is not a market address.' cleanly", () => {
    mockSlab = "not-a-key";
    expect(() => render(React.createElement(LeanTrade))).not.toThrow();
    expect(screen.getByTestId("lean-trade-bad-address")).toBeTruthy();
  });
});
