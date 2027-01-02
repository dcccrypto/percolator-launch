// @vitest-environment happy-dom
/** #4139 lets a list be read every 5 minutes for a wallet whose trading account holds nothing. On a user's market the money is in a seat: such a wallet is not idle. */
import { it, expect, vi, beforeEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
const h = vi.hoisted(() => ({ opts: [] as { maySlow?: boolean }[], data: undefined as unknown }));
vi.mock("@/hooks/lean/usePolled", () => ({ usePolled: (_k: unknown, _s: unknown, _f: unknown, _o: unknown, p: { maySlow?: boolean }) => { h.opts.push(p); return { data: h.data, error: undefined, mutate: async () => {}, kick: () => {}, overdue: () => null, waiting: () => null, readAt: () => null }; } }));
vi.mock("@/hooks/useWalletCompat", () => { const w = { publicKey: null, connected: false }; return { useWalletCompat: () => w }; });
import { useMarketLimits } from "@/hooks/lean/addons/useMarketLimits";
import { lookOnly } from "@/lib/engine/first-look";
import type { MarketItem } from "@/lib/engine/addons/views/read";

const me = Keypair.generate().publicKey;
const read = (...items: object[]) => ({ items, incomplete: false, unchecked: false, uncheckedKey: "", closedKey: "" });
const last = () => h.opts[h.opts.length - 1]!.maySlow;
const open = (owner: typeof me | null, maySlow = true) => renderHook(() => useMarketLimits({} as never, owner, undefined, { ticket: false, maySlow }));
beforeEach(() => { h.opts = []; h.data = undefined; });

it.each([
  ["not read yet", undefined, false],
  ["a seat with a position", read({}, { seat: {}, position: {} }), false],
  ["a seat with money and no position", read({ seat: {} }), false],
  ["a position without a seat", read({ position: {} }), false],
  ["neither", read({}, { position: null }), true],
] as const)("a wallet the account calls idle: %s", (_n, data, slow) => { h.data = data; open(me); expect(last()).toBe(slow); });
it("a visitor's list may slow at once; a page that does not allow it never does", () => { open(null); expect(last()).toBe(true); h.data = read({}); open(me, false); expect(last()).toBe(false); });
it("a seat taken while the list was slow puts it back on its interval, and a wallet that connects starts on it", () => {
  h.data = read({}); const r = renderHook(({ o }) => useMarketLimits({} as never, o, undefined, { ticket: false, maySlow: true }), { initialProps: { o: me as typeof me | null } });
  expect(last()).toBe(true); act(() => { h.data = read({ seat: {} }); r.rerender({ o: me }); }); expect(last()).toBe(false);
  act(() => { h.data = read({}); r.rerender({ o: null }); }); expect(last()).toBe(true);
  act(() => { h.data = undefined; r.rerender({ o: me }); }); expect(last()).toBe(false);
});
it("a list that is only looked at carries no seat and no position, and says the wallet was not read", () => {
  const [x] = lookOnly([{ asset: "A", seat: {}, position: {} } as unknown as MarketItem]);
  expect(x).toMatchObject({ asset: "A", position: null, walletUnknown: true }); expect("seat" in x!).toBe(false);
});
