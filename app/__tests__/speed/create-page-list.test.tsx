/** /create says nothing about markets before it has read them: the start page's list is told so (TrendingTokens). */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";

const seen = vi.hoisted(() => ({ items: undefined as unknown[] | undefined, marketsOn: [] as unknown[] }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }) }));
vi.mock("@/components/lean/addons/LaunchTokenPanel", () => ({ LaunchTokenPanel: (p: { marketsOn?: unknown }) => { seen.marketsOn.push(p.marketsOn); return null; } }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ error: null, adapter: {}, addons: { loaded: true, ctx: {}, caps: { tokenMarkets: true } } }),
  useLeanAccount: () => ({}), useLeanAppFaucet: () => ({ enabled: false }),
}));
vi.mock("@/components/lean/app/shared", () => ({ isCreator: () => false, useOrderedMarkets: () => ({ items: seen.items, ordered: [], nameOf: () => "", refresh: () => {} }) }));
import LeanCreate from "@/components/lean/app/pages/LeanCreate";

afterEach(() => { cleanup(); seen.marketsOn.length = 0; seen.items = undefined; });

describe("/create and the market list", () => {
  it("not read yet: the panel gets no answer to which token has a market", () => {
    render(<LeanCreate />);
    expect(seen.marketsOn.at(-1)).toBeUndefined();
  });
  it("read: it does", () => {
    seen.items = [];
    render(<LeanCreate />);
    expect(seen.marketsOn.at(-1)).toBeTypeOf("function");
  });
});
