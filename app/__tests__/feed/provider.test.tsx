// @vitest-environment jsdom
/** The one place that decides which reads may lean on the feed: the provider, by page. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

const h = vi.hoisted(() => ({ path: "/" as string | null, idle: true, surface: null as unknown, poll: null as unknown }));
vi.mock("next/navigation", () => ({ usePathname: () => h.path }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }) }));
vi.mock("@/hooks/lean/useLeanEngine", () => ({ useLeanAdapter: () => ({ adapter: null, info: null, error: null, connection: {} }), useLeanActions: () => ({ busy: null }), useLeanData: (...a: unknown[]) => { h.surface = a[4]; return { refresh: async () => {}, idle: h.idle }; } }));
vi.mock("@/hooks/lean/addons/useAddons", () => ({ useAddons: () => ({ ctx: null, caps: null, error: null, loaded: true }) }));
vi.mock("@/hooks/lean/addons/useMarketLimits", () => ({ useMarketLimits: (...a: unknown[]) => { h.poll = a[3]; return { busy: null, items: [] }; } }));
vi.mock("@/hooks/lean/useLeanFaucet", () => ({ useLeanFaucet: () => ({}) }));
import { LeanAppProvider } from "@/components/lean/app/LeanAppProvider";

const at = (path: string | null, idle = true) => { h.path = path; h.idle = idle; render(<LeanAppProvider>x</LeanAppProvider>); const r = { surface: h.surface, poll: h.poll }; cleanup(); return r; };
afterEach(cleanup);
describe("LeanAppProvider and the feed", () => {
  it.each(["/trade", "/trade/abc", "/lean", "/some-new-page", null])("%s: list, account and balance are ticket numbers", (p) => expect(at(p)).toEqual({ surface: { list: true, account: true }, poll: { ticket: true, maySlow: true } }));
  it("/markets: display only, and still not stretched for a wallet with something at stake", () => {
    expect(at("/markets")).toEqual({ surface: { list: false, account: false }, poll: { ticket: false, maySlow: true } });
    expect(at("/markets", false).poll).toEqual({ ticket: false, maySlow: false });
  });
  it("/portfolio: the list is display, the account limits a withdrawal", () => expect(at("/portfolio").surface).toEqual({ list: false, account: true }));
});
