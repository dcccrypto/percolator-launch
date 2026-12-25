// @vitest-environment happy-dom
/** The stop of a pool on the real My Markets page: only for the wallet that owns the liquidity, only where orders are signed. UX_SHOTS_OUT writes the markup for scripts/ux-shots/shoot-html.mjs. */
import { mkdirSync, writeFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { tradingStateOf } from "@/lib/engine/addons/views/enable";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import { fixtureLimits } from "./limits-fixture";

const U = 1_000_000n, me = Keypair.generate().publicKey, state: { items: MarketItem[] } = { items: [] };
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/my-markets" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: me, connected: true, signMessage: async () => new Uint8Array(64) }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/views/lp-withdraw", async (orig) => ({ ...(await orig<typeof import("@/lib/engine/addons/views/lp-withdraw")>()), readLiquidity: async () => ({ locked: true, status: 0, statusName: "Active", recordsOpen: 1n, cfg: {}, book: { address: PublicKey.default, positions: 0, markets: [], capital: 877n * U, lockedMm: 0n, pendingPnl: 0n }, destExists: true, destBalance: 0n }) }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: {}, error: null } }),
  useLeanMarkets: () => ({ items: state.items, lpWithdraw: async () => {}, lpResults: [], pressCount: 0, dismissLpResult: () => {}, busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: me, quoteDecimals: 6, vault: null }),
}));
import LeanMyMarkets from "@/components/lean/app/pages/LeanMyMarkets";
import { LiveServers } from "@/hooks/lean/addons/useLivePrice";

class Fake { static all: Fake[] = []; readyState = 1; onopen: (() => void) | null = null; onmessage: ((e: { data: unknown }) => void) | null = null; onclose: (() => void) | null = null; onerror = null; constructor(readonly url: string) { Fake.all.push(this); } send() {} close() {} }
const relay = { mode: 1, version: 3, fundCarry: 0n, carrySign: 0, halt: 0, multBps: 10_000n, minFundDt: 0n, cumFundE6: 0n, crankCount: 0n, lastPushSlot: 0n } as unknown as RelayCfg;
const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: (100n << 16n) | (100n << 32n), oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
const item = (lpAuth: PublicKey, o: Partial<MarketItem> = {}): MarketItem => ({ address: Keypair.generate().publicKey, label: "BONKY", markPrice: 100n * U, funding: fundingView(relay, fm, 1040n), relayCfg: PublicKey.default, limits: null, limitsInput: fixtureLimits, riskCfg: Keypair.generate().publicKey, position: null, nowSlot: 300n, creator: me, lpAuth, trading: tradingStateOf({ cfg: { lpAuth }, lpEquity: 877n * U }), margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n }, bySeat: true, seat: null, ...o } as MarketItem);
let n = 0; const show = async (it: MarketItem, stop?: unknown) => {
  vi.stubGlobal("WebSocket", Fake); state.items = [it]; const urls = [0, 1, 2].map((i) => `ws://page${++n}-${i}`); const v = render(<LiveServers.Provider value={urls}><LeanMyMarkets /></LiveServers.Provider>); await waitFor(() => expect(screen.getAllByTestId(/^lean-my-market-/).length).toBeGreaterThan(0));
  const s = Fake.all.filter((f) => urls.includes(f.url)); act(() => s.forEach((f) => { f.onopen?.(); f.onmessage?.({ data: JSON.stringify({ t: "ready", pool: it.riskCfg!.toBase58(), slot: "5000", price: "1000000", capUsd: "0", minUsd: "1", stop }) }); })); return v;
};
const dump = (name: string, html: string) => { const d = process.env.UX_SHOTS_OUT; if (d) { mkdirSync(d, { recursive: true }); writeFileSync(`${d}/${name}.html`, html); } };
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("the stop on My markets", () => {
  it("the owner of the liquidity sees it on the card of the market", async () => { const v = await show(item(me), { stopped: true, lostPct: 12.3 }); const p = screen.getByTestId(/^pool-stop-(?!lost|go|said)/); expect(p.textContent).toContain("12.3 %"); expect(p.getAttribute("data-stopped")).toBe("yes"); dump("after-stopped", v.container.innerHTML); });
  it("before the line it says that the size goes down", async () => { const v = await show(item(me), { stopped: false, lostPct: 6.4 }); expect(screen.getByTestId(/^pool-stop-(?!lost|go|said)/).textContent).toContain("smaller positions"); dump("after-near", v.container.innerHTML); });
  it("nothing while all is well", async () => { const v = await show(item(me), { stopped: false, lostPct: 0.4 }); expect(screen.queryByTestId(/^pool-stop-/)).toBeNull(); dump("before", v.container.innerHTML); });
  it("nothing for a creator who does not own the liquidity", async () => { await show(item(Keypair.generate().publicKey), { stopped: true, lostPct: 12.3 }); expect(screen.queryByTestId(/^pool-stop-/)).toBeNull(); });
  it("nothing on a market without signed orders", async () => { const it_ = item(me); delete (it_ as { bySeat?: true }).bySeat; await show(it_, { stopped: true, lostPct: 12.3 }); expect(screen.queryByTestId(/^pool-stop-/)).toBeNull(); });
});
