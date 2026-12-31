// @vitest-environment happy-dom
/** /trade x "Enable trading": state line, no order box, with the reason, until trading is on, the creator's form, named refusals before a prompt. */
import { afterEach, describe, it, expect, vi, onTestFinished } from "vitest";
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";

const up = vi.hoisted(() => ({ live: true }));
vi.mock("@/hooks/lean/addons/useProgramRules", () => ({ useProgramRules: () => ({ lock: up.live, newShares: up.live, again: () => {} }) }));
vi.mock("@/components/lean/app/LeanAppProvider", async () => (await import("../helpers/trade-page")).provider());
vi.mock("@/hooks/useWalletCompat", async () => (await import("../helpers/trade-page")).walletCompat());
vi.mock("@/components/lean/app/trade/LeanChart", async () => (await import("../helpers/trade-page")).chart());
vi.mock("@/hooks/lean/useIndexStats", async (orig) => (await import("../helpers/trade-page")).indexStats(orig));
vi.mock("@/hooks/lean/addons/useSeat", async (orig) => (await import("../helpers/trade-page")).seat(orig));
vi.mock("next/navigation", async () => (await import("../helpers/trade-page")).navigation());
vi.mock("@/components/lean/app/shared", async (orig) => (await import("../helpers/trade-page")).shared(orig));

import LeanTrade from "@/components/lean/app/pages/LeanTrade";
import { EnableTradingBox } from "@/components/lean/addons/MarketLimitsPanel";
import { renderTrade, byId } from "../helpers/trade-page";
import { fundingView, PREM_ZERO } from "@/lib/engine/addons/views/funding";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { RelayCfg } from "@/lib/engine/addons/views/types";
import { tradingStateOf, type TradingState } from "@/lib/engine/addons/views/enable";

const U = 1_000_000n;
const creator = Keypair.generate().publicKey, other = Keypair.generate().publicKey, k = PublicKey.default;
const fm = { markPrice: 100n * U, lastOracleSlot: 1000n, maxMoveBps: 5n, fundingCfg: 100n << 16n | 100n << 32n, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, maxStaleness: 600n, premiumRaw: PREM_ZERO };
const relay = { mode: 1, version: 3, fundCarry: 0n, carrySign: 0, halt: 0, multBps: 10_000n, minFundDt: 0n, cumFundE6: 0n, crankCount: 0n, lastPushSlot: 0n } as unknown as RelayCfg;
const addr = new PublicKey("11111111111111111111111111111112");
const id = "111111";
const margins = { imBps: 1000n, mmBps: 500n, tradeFeeBps: 10n, minMm: 1000n, markPrice: 150_000_000n };
const stage = (s: "no-risk" | "no-liquidity" | "ready"): TradingState =>
  tradingStateOf({ cfg: s === "no-risk" ? null : { lpAuth: creator }, lpEquity: s === "ready" ? 1000n * U : 0n });
const item = (s: Parameters<typeof stage>[0], o: Partial<MarketItem> = {}): MarketItem => ({
  address: addr, label: "Market 1111…1112", markPrice: 100n * U, funding: fundingView(relay, fm, 1040n), relayCfg: k, limits: null, limitsInput: fixtureLimits,
  riskCfg: s === "no-risk" ? null : k, position: null, nowSlot: 300n, creator, trading: stage(s), margins, ...o,
});
import { fixtureLimits } from "./limits-fixture";
const show = (it: MarketItem, wallet: PublicKey | null, data: Record<string, unknown> = {}) => renderTrade(it, { wallet, data, LeanTrade });
const done = () => { cleanup(); __forgetTypedForTest(); };

afterEach(() => done());

describe("Enable trading on /trade", () => {
  it("not set up: the state line, the reason in place of the order box, no Close without a position, no wallet needed to read it", async () => {
    await show(item("no-risk"), null);
    expect(byId(`enable-state-${id}`).textContent).toBe("Not open yet");
    expect(byId(`enable-${id}`).getAttribute("data-stage")).toBe("no-risk");
    expect(screen.queryByTestId("seat-submit")).toBeNull();
    expect(screen.queryByTestId("seat-close")).toBeNull();
    expect(byId("lean-ticket-blocked").textContent).toMatch(/This market is not open for trading yet/);
  });
  it.each(["no-risk", "no-liquidity"] as const)("stage %s: no order can be made even with a wallet connected, and the reason stands there", async (s) => {
    await show(item(s), creator);
    expect(byId("lean-ticket-blocked").textContent).toMatch(s === "no-risk" ? /not open for trading yet/ : /vault is empty/i);
    expect(screen.queryByTestId("seat-submit")).toBeNull();
    expect(byId(`enable-${id}`).getAttribute("data-stage")).toBe(s);
  });
  it("ready: the order box, no blocked line, no form", async () => {
    await show(item("ready", { bySeat: true, status: 0 }), creator); fireEvent.change(byId("seat-money"), { target: { value: "10" } });
    expect(byId("seat-submit")).toBeEnabled();
    expect(screen.queryByTestId("lean-ticket-blocked")).toBeNull();
    expect(screen.queryByTestId(`enable-${id}`)).toBeNull();
  });
  it.each([["no-liquidity", "Adding"], ["no-risk", "Opening"]] as const)("while its press is out (%s) the button names the wallet when it is asked, and only then", (s, own) => {
    const ui = (busy: boolean, status: string | null) => <EnableTradingBox item={item(s)} id={id} busy={busy} connected wallet={creator} onEnable={() => {}} walletBalance={5_000n * U} status={status} />, r = render(ui(false, null)), button = () => byId(`enable-submit-${id}`).textContent;
    fireEvent.change(byId(`enable-lp-${id}`), { target: { value: "1000" } }); fireEvent.click(byId(`enable-submit-${id}`));
    r.rerender(ui(true, "Adding to your vault…")); expect(button()).toContain(own); r.rerender(ui(true, "Waiting for your wallet…")); expect(button()).toContain("Confirm in wallet"); r.rerender(ui(true, null)); expect(button()).toContain(own);
  });
  it("the box itself on an open market says the liquidity and offers no form", () => {
    render(<EnableTradingBox item={item("ready")} id={id} busy={false} connected wallet={creator} onEnable={() => {}} />);
    expect(byId(`enable-state-${id}`).textContent).toBe("Open. Vault 1000 USDC");
    expect(screen.queryByTestId(`enable-submit-${id}`)).toBeNull();
  });
  it("an emptied vault: said that what goes in first fills up the start and stays; before the first opening there is nothing to fill up", () => {
    const at = (stage: "no-liquidity" | "no-risk") => { render(<EnableTradingBox item={item(stage)} id={id} busy={false} connected wallet={creator} onEnable={() => {}} />); const t = byId(`enable-lock-${id}`).textContent; cleanup(); return t; };
    expect(at("no-liquidity")).toContain("What you add first fills up what you started with, and stays in too."); expect(at("no-risk")).not.toContain("fills up");
  });
  it("a market without a setup state (base deployment market) is not blocked", async () => {
    await show({ ...item("ready", { bySeat: true, status: 0 }), trading: undefined, creator: null }, creator); fireEvent.change(byId("seat-money"), { target: { value: "10" } });
    expect(byId("seat-submit")).toBeEnabled();
    expect(screen.queryByTestId(`enable-${id}`)).toBeNull();
  });
  it("another wallet sees who can enable it, and no form", async () => {
    await show(item("no-risk"), other);
    expect(byId(`enable-creator-only-${id}`).textContent).toMatch(/its creator can open it/i);
    expect(screen.queryByTestId(`enable-submit-${id}`)).toBeNull();
  });
  it("before the update, the creator's form: defaults from the market, authorities and exit-window text said, one click sends the choices", async () => {
    up.live = false; onTestFinished(() => { up.live = true; }); // a site that ships before the program update
    const enableTrading = vi.fn(async () => {});
    const record = PublicKey.unique(); // the market's Launcher MarketRecord: RC v8c InitRisk needs it
    await show(item("no-risk", { record }), creator, { enableTrading });
    expect((screen.getByTestId(`enable-lp-${id}`) as HTMLInputElement).value).toBe("1000");
    expect((screen.getByTestId(`enable-spread-${id}`) as HTMLInputElement).value).toBe("0.2");
    expect((screen.getByTestId(`enable-lev-${id}`) as HTMLInputElement).value).toBe("10");
    const text = screen.getByTestId(`enable-form-${id}`).textContent!;
    expect(text).toContain("close your whole position"); // PROD-022 exit-window text
    const lock = screen.getByTestId(`enable-lock-${id}`);
    expect(lock.textContent).toMatch(/cannot take money out of your vault while anyone has an open position/); expect(lock.textContent).toMatch(/no time limit/);
    expect(lock.closest("details")).toBeNull(); // in view next to the button
    // what can be taken out, said BEFORE the deposit
    expect(text).toMatch(/take your vault's money out whenever nobody has an open position on the market/);
    expect(text).toMatch(/While someone does, all of it stays in, with no time limit/);
    expect(text).not.toMatch(/settlement/);
    fireEvent.change(screen.getByTestId(`enable-lp-${id}`), { target: { value: "2500" } });
    fireEvent.click(screen.getByTestId(`enable-submit-${id}`));
    expect(enableTrading).toHaveBeenCalledWith({ market: addr, creator, record, lpAmount: 2500n * U, spreadBps: 20n, maxLevX100: 1000n, refill: false, saidUnlocked: true }, expect.any(Function));
  });
  it("a choice the program would refuse is named and nothing can be sent: leverage above the market's limit, zero liquidity", async () => {
    const enableTrading = vi.fn(async () => {});
    await show(item("no-risk"), creator, { enableTrading });
    fireEvent.change(screen.getByTestId(`enable-lev-${id}`), { target: { value: "11" } });
    expect(screen.getByTestId(`enable-refusals-${id}`).textContent).toMatch(/top leverage \(11x\) is above what this market's margin allows \(10x\)/i);
    expect(screen.getByTestId(`enable-submit-${id}`)).toBeDisabled();
    fireEvent.change(screen.getByTestId(`enable-lev-${id}`), { target: { value: "10" } });
    fireEvent.change(screen.getByTestId(`enable-lp-${id}`), { target: { value: "0" } });
    expect(screen.getByTestId(`enable-refusals-${id}`).textContent).toMatch(/above zero/i);
    expect(screen.getByTestId(`enable-submit-${id}`)).toBeDisabled();
    fireEvent.click(screen.getByTestId(`enable-submit-${id}`));
    expect(enableTrading).not.toHaveBeenCalled();
  });
  it("busy or not connected: the button is off; on a half-set-up market it says it continues", async () => {
    await show(item("no-liquidity"), null);
    expect(screen.queryByTestId(`enable-submit-${id}`)).toBeNull();
    done();
    await show(item("no-liquidity"), creator, { busy: "enable trading" });
    expect(screen.getByTestId(`enable-submit-${id}`)).toBeDisabled();
    expect(screen.getByTestId(`enable-submit-${id}`).textContent).toBe("Add to your vault");
    done();
    // only this button, on a market shown as emptied, may send a plain deposit
    const enableTrading = vi.fn(async () => {});
    await show(item("no-liquidity"), creator, { enableTrading });
    expect(screen.getByTestId(`enable-submit-${id}`)).toBeDisabled(); // no start amount: right after a deposit landed the same press must not offer it again
    fireEvent.change(screen.getByTestId(`enable-lp-${id}`), { target: { value: "1000" } });
    fireEvent.click(screen.getByTestId(`enable-submit-${id}`));
    expect(enableTrading).toHaveBeenCalledWith(expect.objectContaining({ market: addr, refill: true }), expect.any(Function));
  });
});
