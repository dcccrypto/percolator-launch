// @vitest-environment jsdom
/** The one place that decides which reads may lean on the feed: the provider, by page. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

const h = vi.hoisted(() => ({ path: "/" as string | null, wallet: null as unknown, surface: null as unknown, holds: null as unknown, poll: null as unknown, items: [] as object[] | undefined }));
vi.mock("next/navigation", () => ({ usePathname: () => h.path }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: h.wallet }) }));
vi.mock("@/hooks/lean/useLeanEngine", () => ({ useLeanAdapter: () => ({ adapter: null, info: null, error: null, connection: {} }), useLeanData: (...a: unknown[]) => { h.surface = a[4]; h.holds = a[5]; return { refresh: async () => {} }; } }));
vi.mock("@/hooks/lean/addons/useAddons", () => ({ useAddons: () => ({ ctx: null, caps: null, error: null, loaded: true }) }));
vi.mock("@/hooks/lean/addons/useMarketLimits", () => ({ useMarketLimits: (...a: unknown[]) => { h.poll = a[3]; return { busy: null, items: h.items }; } }));
vi.mock("@/hooks/lean/useLeanFaucet", () => ({ useLeanFaucet: () => ({}) }));
import { LeanAppProvider } from "@/components/lean/app/LeanAppProvider";

const at = (path: string | null, wallet: unknown = null) => { h.path = path; h.wallet = wallet; render(<LeanAppProvider>x</LeanAppProvider>); const r = { surface: h.surface, poll: h.poll }; cleanup(); return r; };
afterEach(cleanup);
describe("LeanAppProvider and the feed", () => {
  it.each(["/trade", "/trade/abc", "/lean", "/some-new-page", null])("%s: list and balance are ticket numbers", (p) => expect(at(p)).toEqual({ surface: { list: true, account: true }, poll: { ticket: true, maySlow: true } }));
  it("/markets: display only", () => {
    expect(at("/markets")).toEqual({ surface: { list: false, account: false }, poll: { ticket: false, maySlow: true } });
    expect(at("/markets", { toBase58: () => "w" }).poll).toEqual({ ticket: false, maySlow: true }); // whoever has a seat keeps the interval by the list's own rule (seat-not-idle.test.tsx)
  });
  it.each([["not read yet", undefined, true], ["a seat", [{ asset: "A" }, { asset: "B", seat: {} }], true], ["a position", [{ position: {} }], true], ["not known of one market", [{ walletUnknown: true }], true], ["nothing", [{}, { position: null }], false]] as const)("the account's numbers may slow only for a wallet that has nothing: %s", (_n, items, holds) => {
    h.items = (items as readonly object[] | undefined)?.map((x, i) => ({ funding: { kind: "none" }, address: { toBase58: () => `m${i}` }, ...x })) as never; at("/markets", { toBase58: () => "w" }); h.items = []; expect(h.holds).toBe(holds);
  });
  it("/portfolio: the list is display, the wallet's own money is not", () => expect(at("/portfolio").surface).toEqual({ list: false, account: true }));
});
