// @vitest-environment happy-dom
/** launch#4256, round 2: what was read once more before the push. A name nobody asked for, a press without a word, a place without a word. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { Keypair, PublicKey } from "@solana/web3.js";
import { SWRConfig } from "swr";

const h = vi.hoisted(() => ({ wallet: null as any, app: null as any, items: [] as any, stakes: undefined as any, left: [] as any[], names: vi.fn(), send: vi.fn() }));
vi.mock("next/navigation", async (o) => ({ ...(await o<object>()), useParams: () => ({}), usePathname: () => "/", useRouter: () => ({ push() {}, replace() {}, prefetch() {} }), useSearchParams: () => new URLSearchParams() }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => h.wallet ?? { publicKey: null } }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanApp: () => h.app, useLeanMarkets: () => ({ items: h.items }), useLeanAccount: () => ({ wallet: h.wallet?.publicKey ?? null, tokenBalance: null, actions: { busy: null }, refresh: async () => {} }), useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
vi.mock("@/lib/engine/addons/views/market-names", async (o) => ({ ...(await o<object>()), namesOf: (...a: unknown[]) => h.names(...a) }));
vi.mock("@/lib/engine/addons/views/stake", async (o) => ({ ...(await o<object>()), readFunds: async () => ({ funds: [], unread: 0 }) }));
vi.mock("@/components/lean/addons/BufferPanel", async (o) => ({ ...(await o<object>()), useBuffers: () => ({ data: h.stakes }), BufferBlock: () => null, BufferAdd: () => null, BufferStakes: ({ named }: { named: (k: string) => unknown }) => <p data-testid="stake-names">{(h.stakes?.rows ?? []).map((x: { pool: { market: PublicKey } }) => { const n = named(x.pool.market.toBase58()); return typeof n === "string" ? n : (n as { name: string }).name; }).join()}</p> }));
vi.mock("@/lib/engine/addons/my-money", async (o) => ({ ...(await o<object>()), readLeft: async () => ({ left: h.left, unread: 0 }) }));
vi.mock("@/lib/engine/addons/seat/read", async (o) => ({ ...(await o<object>()), readSeatView: async () => null }));
vi.mock("@/lib/engine/addons/seat/plans", async (o) => ({ ...(await o<object>()), planOf: new Proxy({}, { get: () => async () => ({ label: "x", signers: [], instructions: [] }) }) }));
vi.mock("@/lib/engine/send", async (o) => ({ ...(await o<object>()), sendWithRetry: (a: unknown) => h.send(a) }));

import { ClosedSeats } from "@/components/lean/addons/ClosedSeats";
import LeanStake from "@/components/lean/app/pages/LeanStake";
import { readNamed, useNamed } from "@/components/lean/app/pages/portfolio/names";
import { ChartPicture } from "@/components/lean/app/trade/chart/ChartPicture";
import { MarketInfo } from "@/components/lean/app/trade/MarketInfo";
import { TradeFrame } from "@/components/lean/app/trade/TradeFrame";
import { forgetNames } from "@/lib/engine/addons/views/known-names";
import { visibleItems, type MarketItem } from "@/lib/engine/addons/views/read";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const key = () => Keypair.generate().publicKey, wait = (ms = 40) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
const fresh = (x: React.ReactNode) => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{x}</SWRConfig>;
const anew = () => ({ conn: { rpcEndpoint: "x" }, dep: { risk: key(), feedRelay: key() }, lean: { isTransientError: () => false } }) as any; let ctx = anew();
beforeEach(() => { vi.clearAllMocks(); ctx = anew(); forgetNames(); h.wallet = null; h.items = []; h.stakes = undefined; h.left = []; h.app = { adapter: {}, addons: { ctx, caps: { tokenMarkets: {} }, loaded: true } }; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("a market whose name nobody asked for", () => {
  const mk = key(), at = mk.toBase58(), aside = (more: object = {}) => visibleItems([{ address: mk, unlisted: true, asset: null, official: false, label: `Market ${at.slice(0, 4)}…`, ...more } as unknown as MarketItem], null);
  const Name = ({ items }: { items: MarketItem[] }) => <p data-testid="n">{useNamed(ctx, items, [at])(at).name}</p>, said = () => screen.getByTestId("n").textContent;
  it("one that is off the list and has no name of its own is asked for, and waits until then", async () => {
    let answer!: (m: Map<string, unknown>) => void; h.names.mockImplementation(() => new Promise((y) => { answer = y; })); render(fresh(<Name items={aside()} />)); await wait(); expect(h.names.mock.calls[0]![1]).toEqual([at]); expect(said()).toBe("Loading…");
    await act(async () => { answer(new Map([[at, { name: "RAY", mint: "m", unitExp: -6 }]])); }); await wait(); expect(said()).toBe("RAY");
  });
  it("nor is it written to a file as 'Unnamed market' while the list of tokens cannot be read", async () => { h.names.mockRejectedValue(new Error("busy")); await expect(readNamed(ctx, aside(), [at])).rejects.toThrow(); });
  it("control: one that is off the list and has its name is not asked for", async () => { render(fresh(<Name items={aside({ asset: "WIF", label: "WIF" })} />)); await wait(); expect(h.names).not.toHaveBeenCalled(); expect(said()).toContain("WIF"); });
  it("the stake page asks for the markets of the wallet's own stakes too", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 503 })); h.wallet = { publicKey: key() }; h.stakes = { rows: [{ pool: { market: mk } }], unread: 0 }; h.names.mockImplementation(() => new Promise(() => {}));
    render(fresh(<LeanStake />)); await wait(); expect(h.names.mock.calls.flatMap((c) => c[1] as string[])).toContain(at); expect(screen.getByTestId("stake-names").textContent).toBe("Loading…");
  });
});

describe("a press that says nothing", () => {
  it("an account of a closed market: every step is told, and gone at the end", async () => {
    let ask!: () => void, sign!: () => void, land!: () => void; const me = key();
    h.send.mockImplementation(async (a: { plan(): Promise<unknown>; wallet: { signTransaction(t: unknown): Promise<unknown> } }) => { await new Promise<void>((y) => { ask = y; }); const plan = await a.plan(); await a.wallet.signTransaction({}); await new Promise<void>((y) => { land = y; }); return { signature: "sig", plan }; });
    h.wallet = { publicKey: me, signTransaction: (t: unknown) => new Promise((y) => { sign = () => y(t); }) };
    h.left = [{ address: key(), pool: { program: key(), cfg: key(), percolator: key(), dex: key(), market: key(), lpPortfolio: key(), rcPda: key() }, worth: 5_000_000n, held: 0n, position: null, steps: ["end"], wait: null }];
    render(fresh(<ClosedSeats ctx={ctx} wallet={me} items={[]} />)); await wait(); const now = () => screen.queryByTestId("closed-seats-now")?.textContent ?? null; expect(now()).toBeNull();
    fireEvent.click(screen.getByTestId("closed-seat-end")); await wait(5); expect(now()).toBe("Preparing…"); expect(screen.getByTestId("closed-seats-now").getAttribute("role")).toBe("status");
    await act(async () => { ask(); }); await wait(5); expect(now()).toBe("Waiting for your wallet…"); await act(async () => { sign(); }); await wait(5); expect(now()).toBe("Approved. Sending…"); await act(async () => { land(); }); await wait(5); expect(now()).toBeNull();
  });
  it("the creator's own updates in the market's box", () => {
    const me = key(); h.wallet = { publicKey: me }; const P = fixtureLimits.market.markPrice, it0 = { address: key(), label: "WIF", asset: "WIF", markPrice: P, creator: me, relayCfg: key(), riskCfg: key(), limitsInput: fixtureLimits, limits: null, margins: null, funding: { kind: "none" }, trading: { stage: "ready" } } as unknown as MarketItem;
    const ui = (m: object) => fresh(<MarketInfo it={it0} m={{ busy: null, status: null, statusTx: null, actionError: null, statusOf: it0.riskCfg!.toBase58(), ...m } as never} />), r = render(ui({})); expect(screen.queryByTestId("lean-market-status")).toBeNull();
    r.rerender(ui({ busy: "limits", status: "Waiting for your wallet…" })); expect(screen.getByTestId("lean-market-status").textContent).toBe("Waiting for your wallet…"); r.rerender(ui({ actionError: "You declined in your wallet." })); expect(screen.getByTestId("lean-market-status").textContent).toContain("You declined");
    // the owner's last press was on another market of theirs, or on this one by its other names
    const ended = { status: "The market has ended. Now withdraw.", statusTx: "sig" }; for (const m of [{ ...ended, statusOf: key().toBase58() }, { ...ended, statusOf: null }, { actionError: "You declined in your wallet.", statusOf: key().toBase58() }]) { r.rerender(ui(m)); expect(screen.queryByTestId("lean-market-status")).toBeNull(); }
    for (const of of [it0.address, it0.relayCfg!, it0.riskCfg!]) { r.rerender(ui({ ...ended, statusOf: of.toBase58() })); expect(screen.getByTestId("lean-market-status").textContent).toContain("The market has ended."); }
  });
});

describe("a place that says nothing", () => {
  it("the chart, while its code is on its way", () => { expect(render(<ChartPicture {...({} as any)} />).container.textContent).toContain("The chart is loading."); });
  it("the list of markets beside the chart, once", () => { const at = document.createElement("div"); at.innerHTML = renderToStaticMarkup(<TradeFrame />); expect(at.textContent!.split("The markets are loading.").length).toBe(2); });
});
