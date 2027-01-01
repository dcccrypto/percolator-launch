// @vitest-environment happy-dom
/** The withdraw panel on a pool with the creator's lock, in its four states, and the other words that change with it. */
import { afterEach, describe, it, expect, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { SWRConfig } from "swr";
import { Keypair, PublicKey } from "@solana/web3.js";

const me = Keypair.generate().publicKey, CFG = Keypair.generate().publicKey;
const s = vi.hoisted(() => ({ liq: null as unknown, live: false, run: vi.fn(), plan: vi.fn(async () => ({})), holders: { list: [] as unknown[], whole: true } }));
vi.mock("@/lib/engine/addons/views/closing", async (o) => ({ ...(await o<object>()), sendCloseHolders: (...a: unknown[]) => (s.plan as (...x: unknown[]) => unknown)(...a), readHolders: async () => s.holders }));
vi.mock("@/hooks/lean/addons/useProgramRules", () => ({ useProgramRules: () => ({ lock: s.live, newShares: s.live, again: () => {} }) }));
vi.mock("@/lib/engine/addons/views/lp-withdraw", async (o) => ({ ...(await o<object>()), readLiquidity: async () => s.liq }));
vi.mock("@/lib/engine/addons/views/start-money", async (o) => ({ ...(await o<object>()), readStart: async () => 100_000_000n }));
vi.mock("@/lib/engine/addons/context", async (o) => ({ ...(await o<object>()), runPlan: (...a: unknown[]) => s.run(...a) }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: me, signTransaction: async (t: unknown) => t }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/views/enable", async (o) => ({ ...(await o<object>()), readEnableChain: async () => ({ closed: false, stays: false, cfg: { lpAuth: me }, walletBalance: 5_000_000_000n }) }));
vi.mock("@/hooks/lean/usePolled", () => ({ usePolled: () => ({ data: { items: [] }, mutate: async () => undefined, kick: () => {} }) }));
import { LiquidityWithdrawPanel } from "@/components/lean/addons/LiquidityWithdrawPanel";
import { EnableTradingBox } from "@/components/lean/addons/MarketLimitsPanel";
import { useMarketLimits } from "@/hooks/lean/addons/useMarketLimits";
import { AddLiquidity } from "@/components/lean/app/pages/creator/AddLiquidity";

const NOW = 1_800_000_000n;
const state = (lock?: { end: bigint | null; ended: boolean; now: bigint | null }) => ({
  status: 0, statusName: "Active", locked: false, by: null, left: 0, settles: 0, destExists: true, ...(lock ? { lock } : {}),
  book: { address: PublicKey.default, capital: 500_000_000n, lockedMm: 0n, positions: 0, pendingPnl: 0n, markets: [] },
});
const id = CFG.toBase58().slice(0, 6), q = (t: string) => screen.queryByTestId(`${t}-${id}`);
const notice = vi.fn(async () => {}), withdraw = vi.fn(async () => {});
const open = async (lock?: Parameters<typeof state>[0]) => {
  s.liq = state(lock);
  render(<SWRConfig value={{ provider: () => new Map() }}><LiquidityWithdrawPanel ctx={{} as never} cfgAddress={CFG} wallet={me} busy={false} status={null} pressCount={0} results={[]} onDismiss={() => {}} onWithdraw={withdraw} onEnd={undefined} onSettle={undefined} onNotice={notice} onCloseLeft={undefined} /></SWRConfig>);
  await screen.findByTestId(`lpw-row-${id}`);
};
afterEach(() => { cleanup(); notice.mockClear(); s.live = false; });

describe("the panel", () => {
  // no lock: the box of before; this one passes on the code before the lock too
  it("no lock: the withdraw box, and nothing of a notice", async () => {
    await open(); expect(q("lpw-notice")).toBeNull(); expect(q("lpw-submit")).toBeTruthy(); expect(q("lpw-amount")).toBeTruthy(); expect(q("lpw-lock")).toBeTruthy();
  });
  it("locked: no box; the notice is asked about once more, with what it does, before it is sent", async () => {
    await open({ end: null, ended: false, now: NOW });
    expect(q("lpw-submit")).toBeNull(); expect(q("lpw-amount")).toBeNull(); expect(q("lpw-start")).toBeNull();
    fireEvent.click(q("lpw-give-notice")!); expect(notice).not.toHaveBeenCalled();
    expect(q("lpw-notice-ask")!.textContent).toMatch(/cannot be taken back\. On .*January 2027.* trading on this market ends\. You can withdraw once nobody has a position, which can take longer\. From that date anybody may close them: there is a button for it on your market's page\. .* can refuse while the market's price is far from the token's/);
    fireEvent.click(q("lpw-notice-no")!); expect(q("lpw-notice-ask")).toBeNull(); expect(notice).not.toHaveBeenCalled();
    fireEvent.click(q("lpw-give-notice")!); fireEvent.click(q("lpw-notice-yes")!); expect(notice).toHaveBeenCalledWith(CFG);
  });
  it("notice given: the date and the time left, no button, no box", async () => {
    await open({ end: NOW + 90_000n, ended: false, now: NOW });
    expect(q("lpw-notice")!.textContent).toMatch(/take nothing out before .*2027.*Time left: 1 day 1 hour\./); expect(q("lpw-give-notice")).toBeNull(); expect(q("lpw-submit")).toBeNull();
  });
  it("ended: the box of today, all of it free, and the start is not asked for", async () => {
    await open({ end: NOW, ended: true, now: NOW });
    expect(q("lpw-notice")).toBeNull(); expect(q("lpw-submit")).toBeTruthy(); expect(q("lpw-full")).toBeTruthy(); expect(q("lpw-start")).toBeNull(); expect(q("lpw-unpriced")).toBeNull();
  });
});

describe("who still holds, and the close that anybody may send", () => {
  const close = vi.fn(async () => {}), end = vi.fn(async () => {}), hold = { list: [{ wallet: me, seat: me, portfolio: CFG, side: "long", notional: 5_000_000n }], whole: true };
  const panel = async (o: object) => { s.liq = { ...state(), ...o }; s.holders = hold; render(<SWRConfig value={{ provider: () => new Map() }}><LiquidityWithdrawPanel ctx={{} as never} cfgAddress={CFG} wallet={me} busy={false} status={null} pressCount={0} results={[]} onDismiss={() => {}} onWithdraw={withdraw} onEnd={end} onSettle={undefined} onNotice={notice} onCloseLeft={close} /></SWRConfig>); await screen.findByTestId(`lpw-row-${id}`); };
  it("from the notice on the creator sees them, and no button yet", async () => {
    await panel({ lock: { end: NOW + 90_000n, ended: false, now: NOW } }); expect((await screen.findByTestId(`lpw-holders-${id}`)).textContent).toMatch(/^1 open position:/); expect(q("lpw-close-left")).toBeNull(); expect(q("lpw-end")).toBeNull();
  });
  it("without a notice they are not asked for", async () => { await panel({ lock: { end: null, ended: false, now: NOW } }); expect(q("lpw-holders")).toBeNull(); expect(q("lpw-holders-wait")).toBeNull(); });
  it("after the date the button closes them, on this market", async () => {
    await panel({ locked: true, lock: { end: NOW, ended: true, now: NOW } }); expect((await screen.findByTestId(`lpw-holders-${id}`)).textContent).toContain("yours with them if you have one here"); fireEvent.click(await screen.findByTestId(`lpw-close-left-${id}`)); expect(close).toHaveBeenCalledWith(CFG);
  });
  it("a day without a price before the date: the market can be ended here", async () => { await panel({ end: 0n, lock: { end: NOW + 90_000n, ended: false, now: NOW } }); fireEvent.click(q("lpw-end")!); expect(end).toHaveBeenCalledWith(CFG); });
  it("a press that stopped before its end: the answer for the page, and the status line", async () => {
    s.plan.mockResolvedValueOnce({ signature: "sig", stopped: { owe: 3, others: 0 } }); const { result } = renderHook(() => useMarketLimits({} as never, me)); let said: unknown; await act(async () => { said = await result.current.closeLeft!(CFG); });
    expect(said).toBe("Stopped with 3 positions still open that owe all they have, or more. Press the button again to go on."); expect(result.current.status).toBe(said);
    s.plan.mockResolvedValueOnce({ signature: "sig" }); await act(async () => { said = await result.current.closeLeft!(CFG); }); expect(said).toBeUndefined(); expect(result.current.status).toMatch(/^Sent\./);
  });
  it("after the stop the creator reads it beside the button", async () => {
    close.mockResolvedValueOnce("Stopped with 3." as never); await panel({ locked: true, lock: { end: NOW, ended: true, now: NOW } }); fireEvent.click(await screen.findByTestId(`lpw-close-left-${id}`)); expect((await screen.findByTestId(`lpw-close-stopped-${id}`)).textContent).toBe("Stopped with 3.");
  });
  it("the press plans the close of this market for this wallet", async () => {
    s.plan.mockResolvedValueOnce({ signature: "sig" }); const { result } = renderHook(() => useMarketLimits({} as never, me));
    await act(async () => { await result.current.closeLeft!(CFG); });
    expect(s.plan).toHaveBeenCalledWith(expect.objectContaining({ wallet: expect.objectContaining({ publicKey: me }) }), expect.stringMatching(/^Approve it in your wallet: positions that are left here are closed/), { cfgAddress: CFG }); expect(result.current).toMatchObject({ statusOf: CFG.toBase58(), statusTx: "sig", pressCount: 1 });
  });
});

describe("the press", () => {
  it("goes through runPlan like End the market, and says on which market", async () => {
    s.run.mockResolvedValueOnce({ signature: "sig" });
    const { result } = renderHook(() => useMarketLimits({} as never, me));
    await act(async () => { await result.current.giveNotice!(CFG); });
    expect(s.run.mock.calls[0]![1]).toBe("Approve it in your wallet: the 7 days start, and this cannot be taken back.");
    expect(result.current).toMatchObject({ statusOf: CFG.toBase58(), statusTx: "sig", pressCount: 1 });
  });
});

describe("the opening form's words", () => {
  const item = (o: object) => ({ address: PublicKey.default, creator: me, trading: { stage: "no-liquidity" }, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n, minMm: 1000n, markPrice: 150_000_000n }, ...o }) as never;
  const said = (o: object) => { cleanup(); render(<EnableTradingBox item={item(o)} id="x" busy={false} connected wallet={me} onEnable={() => {}} />); return screen.getByTestId("enable-lock-x").textContent; };
  it("a locked pool says its lock; an older one keeps its words, with the switch on too", () => {
    expect(said({ riskCfg: CFG, lock: { end: null } })).toBe("The money you start with stays in until 7 days after a public notice. What you add is locked too.");
    expect(said({ riskCfg: CFG })).toMatch(/^The money you start with stays in while the market is open\./);
    s.live = true; expect(said({ riskCfg: CFG })).toMatch(/stays in while the market is open/); expect(said({ riskCfg: null })).toContain("7 days after a public notice");
  });
});

describe("the new launcher's line for the insurance fund", () => {
  it("20,000 shares on the launcher of before, 2,000 on the new one", async () => {
    const { minPoolShares } = await import("@/lib/engine/addons/launcher/split");
    expect([minPoolShares(false), minPoolShares(true)]).toEqual([20_000n, 2_000n]);
  });
});

describe("which vault gets the lock, said before it is made", () => {
  const item = (o: object) => ({ address: PublicKey.default, creator: me, trading: { stage: "no-liquidity" }, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n, minMm: 1000n, markPrice: 150_000_000n }, ...o }) as never;
  const said = (o: object) => { cleanup(); render(<EnableTradingBox item={item(o)} id="x" busy={false} connected wallet={me} onEnable={() => {}} />); return screen.getByTestId("enable-lock-x").textContent; };
  it("a market on a public feed is not told of a lock: the program locks users' markets only", () => {
    s.live = true;
    expect(said({ riskCfg: null, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n, maxMoveBps: 10n } })).toMatch(/^The money you start with stays in while the market is open\./);
    expect(said({ riskCfg: null, margins: { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n, maxMoveBps: 90n } })).toContain("7 days after a public notice");
  });
});

describe("adding to a vault that has reached its end", () => {
  it("nothing more is offered to add, and the words say why", async () => {
    render(<SWRConfig value={{ provider: () => new Map() }}><AddLiquidity ctx={{} as never} wallet={me} market={PublicKey.default} ended after={() => {}} /></SWRConfig>);
    expect(((await screen.findByTestId("add-liquidity-submit")) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId("add-liquidity-ended").textContent).toMatch(/nobody can open a position here again/);
  });
});
