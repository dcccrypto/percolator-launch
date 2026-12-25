// @vitest-environment happy-dom
/** /create with the real useLauncher: a stored unfinished launch whose market was opened elsewhere, and a launcher that asks for an invitation. */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { act, render, screen, cleanup } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";

const h = vi.hoisted(() => ({ me: null as unknown, invite: false, chain: "ready" }));
h.me = Keypair.generate().publicKey;
const feed = { label: "SOL / USD", symbol: "SOL", feed: Keypair.generate().publicKey, feedType: 0, feedId: Buffer.alloc(32, 1), shard: 0 };
vi.mock("@/hooks/useWalletCompat", () => { const w = { signTransaction: async (x: unknown) => x, signAllTransactions: async (x: unknown) => x }; return { useWalletCompat: () => Object.assign(w, { publicKey: h.me, connected: true }), useConnectionCompat: () => ({ connection: null }) }; });
vi.mock("@/lib/engine/addons/launcher", async (orig) => {
  const real = await orig<typeof import("@/lib/engine/addons/launcher")>();
  return { ...real, listLauncherMarkets: async () => [], listKnownFeeds: () => [feed], readFeedState: async () => ({ price: 100_000_000n, publishTime: Math.floor(Date.now() / 1000) }),
    launchEnv: async () => { if (h.invite) throw new Error(real.INVITE_REFUSAL); return { cfg: { minTradeFeeBps: 0n, protocolBps: 1000n, bufferBps: 1000n } }; } };
});
vi.mock("@/lib/engine/addons/views/enable", async (orig) => ({ ...(await orig<object>()), readEnableChain: async () => { if (h.chain === "unread") throw new Error("429"); return { stage: h.chain, closed: false }; } }));
import { CreateMarketPanel } from "@/components/lean/addons/CreateMarketPanel";
import { browserLaunchStore, loadLaunches, saveLaunch, INVITE_REFUSAL } from "@/lib/engine/addons/launcher";
import { newLaunchSession } from "@/lib/engine/addons/launcher/plans";

const launcher = { cfg: Keypair.generate().publicKey, program: Keypair.generate().publicKey };
const ctx = { dep: { launcher }, conn: { getMultipleAccountsInfo: async () => [{ data: Buffer.alloc(8) }, { data: Buffer.alloc(8) }], getAccountInfo: async () => null } } as never;
const mount = async (usdc: bigint) => { render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><CreateMarketPanel ctx={ctx} usdc={usdc} /></SWRConfig>); await act(async () => { await new Promise((r) => setTimeout(r, 80)); }); };
beforeEach(() => { localStorage.clear(); h.invite = false; h.chain = "ready"; vi.stubGlobal("fetch", async () => new Response("{}", { status: 404 })); });
afterEach(cleanup);

describe("/create", () => {
  const stored = (done: [boolean, boolean]) => {
    const inputs = { feed, feedPrice: 100_000_000n, imBps: 1000n, mmBps: 500n, liqFeeBps: 50n, tradeFeeBps: 10n, maxMoveBps: 6n, maxOi: 1n, maxStaleness: 1500n, minMm: 1000n };
    const s = newLaunchSession(inputs as never, h.me as PublicKey); s.done = done; saveLaunch(browserLaunchStore(), launcher.cfg, s);
  };
  it.each([[[true, false]], [[true, true]]] as [[boolean, boolean]][])("a launch (steps %j) whose market was opened from My markets meanwhile is not offered any more, also for a wallet without USDC", async (done) => {
    stored(done); await mount(0n); expect(screen.queryByTestId("launcher-resume")).toBeNull(); expect(screen.queryByTestId("launcher-unfinished")).toBeNull(); expect(screen.getByTestId("launcher-note").textContent).toMatch(/is open/); expect(loadLaunches(browserLaunchStore(), launcher.cfg, h.me as PublicKey)).toEqual([]);
  });
  it.each(["no-risk", "unread"])("one that is not open, or could not be looked at (%s), stays on offer", async (at) => { h.chain = at; stored([true, true]); await mount(5_000_000_000n); expect(screen.getByTestId("launcher-resume")).toBeEnabled(); expect(loadLaunches(browserLaunchStore(), launcher.cfg, h.me as PublicKey)).toHaveLength(1); });
  it("invitation-only launcher: the page does not also say it is still loading", async () => {
    h.invite = true; await mount(5_000_000_000n);
    expect(screen.getByTestId("launcher-error").textContent).toBe(INVITE_REFUSAL);
    expect(screen.queryByTestId("launcher-problems")).toBeNull(); expect(screen.getByTestId("launcher-submit")).toBeDisabled();
  });
});
