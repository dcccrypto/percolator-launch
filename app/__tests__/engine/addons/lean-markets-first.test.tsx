// @vitest-environment happy-dom
/** /lean: tradable markets first, active-but-not-trading next, ended markets behind a collapsed disclosure. */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }), useConnectionCompat: () => ({ connection: null }) }));

import { MarketLimitsList } from "@/components/lean/addons/MarketLimitsPanel";
import { groupMarkets, marketGroup, marketSummary } from "@/lib/engine/addons/views/market-order";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import type { LimitsInput } from "@/lib/engine/addons/views/limits";
import type { TradingState } from "@/lib/engine/addons/views/enable";

const key = () => Keypair.generate().publicKey;
const trading = (stage: TradingState["stage"]) => ({ stage, lpEquity: 0n }) as unknown as TradingState;
const withOi = (oi: bigint) => ({ market: { oiLong: oi, oiShort: 0n, status: 0 } }) as unknown as LimitsInput;
const M = (label: string, o: Partial<MarketItem> = {}): MarketItem => ({
  address: key(), label, markPrice: 100_000_000n, funding: { kind: "none" } as never, relayCfg: null, limits: null, limitsInput: null,
  riskCfg: key(), position: null, nowSlot: 1n, trading: trading("ready"), status: 0, ...o,
});
const noop = async () => {};
const list = (items: MarketItem[]) => render(<MarketLimitsList connected={false} data={{ items, error: null, status: null, actionError: null, busy: null, updateFunding: noop, updateLimits: noop, trade: noop, closePosition: noop }} />);

describe("groupMarkets", () => {
  const live1 = M("live-small", { limitsInput: withOi(5n) }), live2 = M("live-big", { limitsInput: withOi(500n) });
  const notOn = M("not-on", { trading: trading("no-liquidity") }), noRisk = M("no-risk", { riskCfg: null, trading: trading("no-risk") });
  const wind = M("wind", { status: 1 }), resolved = M("resolved", { status: 2, trading: trading("no-risk") });
  it("classifies live / pending / ended", () => {
    expect(marketGroup(live1)).toBe("live");
    expect(marketGroup(notOn)).toBe("pending");
    expect(marketGroup(noRisk)).toBe("pending");
    expect(marketGroup(wind)).toBe("ended");
    expect(marketGroup(resolved)).toBe("ended");
    expect(marketGroup(M("unknown-status", { status: undefined }))).toBe("live");
  });
  it("live first by open interest, then pending, ended apart; chain order for ties", () => {
    const g = groupMarkets([wind, notOn, live1, resolved, noRisk, live2], null);
    expect(g.live.map((x) => x.label)).toEqual(["live-big", "live-small"]);
    expect(g.pending.map((x) => x.label)).toEqual(["not-on", "no-risk"]);
    expect(g.ended.map((x) => x.label)).toEqual(["wind", "resolved"]);
  });
  it("an ended market says so in its summary", () => expect(marketSummary(wind)).toContain("Ended"));
});

describe("MarketLimitsList grouping", () => {
  it("shows live cards first, a 'Not trading yet' heading, and ended markets in a collapsed disclosure", () => {
    const ended = [M("e1", { status: 1 }), M("e2", { status: 2 })];
    list([...ended, M("p1", { trading: trading("no-risk"), riskCfg: null }), M("l1")]);
    const ids = Array.from(document.querySelectorAll("section[data-testid^='limits-']")).map((s) => s.textContent ?? "");
    expect(ids[0]).toContain("l1");
    expect(screen.getByTestId("limits-group-live").textContent).toContain("l1");
    expect(screen.getByTestId("limits-group-pending").textContent).toContain("Not trading yet (1)");
    const d = screen.getByTestId("limits-group-ended") as HTMLDetailsElement;
    expect(screen.getByTestId("limits-ended-toggle").textContent).toBe("Ended markets (2)");
    expect(d.open).toBe(false);
    expect(screen.getByTestId("limits-group-live").textContent).not.toContain("e1");
    fireEvent.click(screen.getByTestId("limits-ended-toggle"));
  });
  it("no live market: says so instead of an empty list", () => {
    list([M("e1", { status: 1 })]);
    expect(screen.getByTestId("limits-none-live")).toBeTruthy();
  });
});

describe("MarketLimitsList with a wallet", () => {
  const me = key();
  const listW = (items: MarketItem[], w: PublicKey = me) => render(<MarketLimitsList connected wallet={w} data={{ items, error: null, status: null, actionError: null, busy: null, updateFunding: noop, updateLimits: noop, trade: noop, closePosition: noop }} />);
  const pos = { side: "long" as const, notional: 1n };
  it("inside live, the wallet's market sorts above a bigger one", () => {
    const big = M("big", { limitsInput: withOi(500n) }), mine = M("mine", { limitsInput: withOi(1n), position: pos });
    expect(groupMarkets([big, mine], me).live.map((x) => x.label)).toEqual(["mine", "big"]);
    // the card needs a full limits input to render; the page order follows groupMarkets, so render the same order with plain cards
    const g = groupMarkets([big, mine], me).live.map((x) => M(x.label, { position: x.position }));
    listW(g);
    const cards = Array.from(document.querySelectorAll("[data-testid='limits-group-live'] > section")).map((s) => s.textContent ?? "");
    expect(cards[0]).toContain("mine");
    expect(cards[1]).toContain("big");
  });
  it.each([["a position", { position: pos }], ["creator", { creator: me }]] as const)("an ended market the wallet holds (%s) opens the Ended section and its card", (_n, o) => {
    listW([M("l1"), M("gone", { status: 1, ...o })]);
    const d = screen.getByTestId("limits-group-ended") as HTMLDetailsElement;
    expect(d.open).toBe(true);
    expect(d.textContent).toContain("gone");
    expect(d.querySelector("[data-open='true']")).toBeTruthy();
  });
  it("an ended market of someone else stays collapsed for a wallet", () => {
    listW([M("l1"), M("gone", { status: 1, creator: key() })]);
    expect((screen.getByTestId("limits-group-ended") as HTMLDetailsElement).open).toBe(false);
  });
  it("the disclosure opens and closes on click", () => {
    list([M("e1", { status: 1 })]);
    const d = screen.getByTestId("limits-group-ended") as HTMLDetailsElement;
    fireEvent.click(screen.getByTestId("limits-ended-toggle"));
    expect(d.open).toBe(true);
    fireEvent.click(screen.getByTestId("limits-ended-toggle"));
    expect(d.open).toBe(false);
  });
  it("once the user collapses Ended, a data refresh that makes the wallet hold an ended market does not re-open it", () => {
    const base = [M("l1")];
    const mk = (held: boolean) => <MarketLimitsList connected wallet={me} data={{ items: [...base, M("gone", { status: 1, ...(held ? { position: pos } : {}) })], error: null, status: null, actionError: null, busy: null, updateFunding: noop, updateLimits: noop, trade: noop, closePosition: noop }} />;
    const r = render(mk(true));
    const d = () => screen.getByTestId("limits-group-ended") as HTMLDetailsElement;
    expect(d().open).toBe(true);
    fireEvent.click(screen.getByTestId("limits-ended-toggle"));
    expect(d().open).toBe(false);
    r.rerender(mk(false)); r.rerender(mk(true));
    expect(d().open).toBe(false);
  });
});

describe("base-manifest market with a symbol and no risk config", () => {
  const base = M("ETH", { riskCfg: null, trading: undefined, baseListed: true });
  it("is tradable, not 'Not trading yet'", () => {
    expect(marketGroup(base)).toBe("live");
    list([base]);
    expect(screen.queryByTestId("limits-group-pending")).toBeNull();
    expect(screen.getByTestId("limits-group-live").textContent).toContain("ETH");
  });
  it("a launcher market with no risk config and no setup state is still pending", () => expect(marketGroup(M("x", { riskCfg: null, trading: undefined }))).toBe("pending"));
});
