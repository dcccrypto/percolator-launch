// @vitest-environment happy-dom
/**
 * RPC load of an idle /lean page (whole LeanJourney, base journey + every add-on hook the stack manifest enables) with a connected wallet that holds a position
 * (fixture "opened"), counted per Connection method over a 60 s fake-timer window. One Connection call = one HTTP request to /api/rpc.
 * Fixture reads of add-on accounts return null (the fixture only has Core), so the add-on cycles are the cheap kind: a lower bound for those.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from "vitest";
import { render, cleanup, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import React from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { deploymentFromManifest } from "@percolator/lean";
import { FixtureConnection, loadFixture } from "./helpers/fixture-connection";

const st = vi.hoisted(() => ({ owner: null as null | import("@solana/web3.js").PublicKey, conn: null as unknown, hits: {} as Record<string, number> }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: st.owner }), useConnectionCompat: () => ({ connection: st.conn }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => null }));
import { __setEngineForTest } from "@/lib/engine/config";
import { LeanJourney } from "@/components/lean/LeanJourney";

const fx = loadFixture("opened");
/** the fixture has no mint account: serve a 6-decimals SPL mint for the quote mint */
class MintFixture extends FixtureConnection {
  async getAccountInfo(k: PublicKey) {
    if (k.toBase58() !== this.fx.usdcMint) return super.getAccountInfo(k);
    const d = Buffer.alloc(82); d[44] = 6; d[45] = 1;
    return { data: d, lamports: 1, owner: TOKEN_PROGRAM_ID, executable: false, rentEpoch: 0 };
  }
}
const manifest = JSON.parse(readFileSync(join(__dirname, "fixtures", "manifest.public.json"), "utf8"));
const stack = JSON.parse(readFileSync(join(__dirname, "fixtures", "stack-manifest.local.json"), "utf8"));
const total = () => Object.entries(st.hits).filter(([k]) => !k.startsWith("gPA ")).reduce((a, [, b]) => a + b, 0);
const setHidden = (h: boolean) => { Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (h ? "hidden" : "visible") }); Object.defineProperty(document, "hidden", { configurable: true, get: () => h }); document.dispatchEvent(new Event("visibilitychange")); };
const swr = ({ children }: { children: React.ReactNode }) => React.createElement(SWRConfig, { value: { provider: () => new Map() } }, children);

beforeAll(async () => { // load the dynamic modules once with real timers
  __setEngineForTest("lean"); st.conn = new MintFixture(fx).asConnection(); st.owner = null;
  const { unmount } = render(<LeanJourney manifest={manifest} addonsManifest={stack} />);
  await waitFor(() => expect(screen.getByTestId("lean-journey")).toBeTruthy(), { timeout: 15_000 });
  await new Promise((r) => setTimeout(r, 500)); unmount(); cleanup();
}, 40_000);
beforeEach(async () => {
  const fc = new MintFixture(fx);
  const holder = (await new (await import("@/lib/engine/lean")).LeanAdapter(fc.asConnection(), deploymentFromManifest(manifest)).client.findPortfolios()).find((r) => r.data.legs.some((l) => l.rawBasis > 0n))!;
  st.owner = holder.data.owner;
  st.hits = {};
  st.conn = new Proxy(fc, { get: (t, p, r) => { const v = Reflect.get(t, p, r); if (typeof v !== "function" || typeof p !== "string" || !/^get/.test(p)) return v; return (...a: unknown[]) => { if (p !== "getMinimumBalanceForRentExemption") st.hits[p] = (st.hits[p] ?? 0) + 1; if (p === "getProgramAccounts") { const k = `gPA ${(a[0] as PublicKey).toBase58().slice(0, 4)} ${JSON.stringify((a[1] as { filters?: unknown[] })?.filters?.map((f: any) => f.dataSize ?? `m${f.memcmp.offset}`))}`; st.hits[k] = (st.hits[k] ?? 0) + 1; } return (v as (...x: unknown[]) => unknown).apply(t, a); }; } });
  __setEngineForTest("lean");
  vi.useFakeTimers(); setHidden(false);
});
afterEach(() => { cleanup(); vi.useRealTimers(); setHidden(false); });

const mount = (addons?: unknown) => render(<SWRConfig value={{ provider: () => new Map() }}><LeanJourney manifest={manifest} addonsManifest={addons} /></SWRConfig>);
const settle = async () => { for (let i = 0; i < 20 && !screen.queryByTestId("lean-journey"); i++) { await new Promise<void>((r) => queueMicrotask(r)); await vi.advanceTimersByTimeAsync(500); } };
const window60 = async () => { await vi.advanceTimersByTimeAsync(5_000); st.hits = {}; await vi.advanceTimersByTimeAsync(60_000); return { ...st.hits, TOTAL: total() }; };

describe("idle /lean page: RPC requests in 60 s, wallet with a position", () => {
  it("base journey only", async () => {
    mount();
    await settle(); await vi.advanceTimersByTimeAsync(3_000);
    expect(screen.getByTestId("lean-journey")).toBeTruthy();
    const h = await window60();
    process.stderr.write(`"IDLE60 base" ${JSON.stringify(h)}\n`);
    expect(h.getProgramAccounts ?? 0).toBeLessThanOrEqual(8);
    expect(h.TOTAL).toBeLessThanOrEqual(60);
    expect(h.getSlot).toBeGreaterThanOrEqual(5); // the connected user's own marks and position are read about every 10 s
  });
  it("a hidden tab makes no request at all; showing it reads again", async () => {
    mount(stack);
    await settle(); await vi.advanceTimersByTimeAsync(5_000);
    setHidden(true); await vi.advanceTimersByTimeAsync(3_000); st.hits = {}; // let the cycle that was in flight finish
    await vi.advanceTimersByTimeAsync(120_000);
    expect(JSON.stringify(st.hits)).toBe("{}");
    setHidden(false);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(total()).toBeGreaterThan(0);
  });
  it("with the add-on stack manifest", async () => {
    mount(stack);
    await settle(); await vi.advanceTimersByTimeAsync(3_000);
    expect(screen.getByTestId("lean-journey")).toBeTruthy();
    const h = await window60();
    process.stderr.write(`"IDLE60 addons" ${JSON.stringify(h)}\n`);
    expect(h.getProgramAccounts ?? 0).toBeLessThanOrEqual(8);
    expect(h.TOTAL).toBeLessThanOrEqual(60);
  });
});
