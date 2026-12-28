// @vitest-environment happy-dom
/** The first reading of the frame, the order and the phone (28 Dec): what was wrong, and beside it what has to stay as it was. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { useState } from "react";
import { Keypair } from "@solana/web3.js";

const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: 5_000_000_000n as bigint | null, claims: 0 }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanAccount: () => ({ ...acc, actions: { busy: null }, refresh: async () => {} }),
  useLeanAppFaucet: () => ({ enabled: true, busy: false, msg: null, claim: async () => { acc.claims++; } }),
  useLeanApp: () => ({ addons: { ctx: null } }),
}));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
vi.mock("@/hooks/lean/useIndexStats", () => ({ useIndexStats: () => ({ pending: false, sparkOf: () => null, forMarket: () => null, volumeOf: () => null }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/trade", useRouter: () => ({ push: () => {} }), useParams: () => ({}) }));
vi.mock("@/components/lean/shell/Notices", () => ({ Notices: () => <div data-testid="s-notices" /> }));
vi.mock("@/components/lean/shell/TopBar", () => ({ TopBar: () => <header data-testid="s-top" /> }));
vi.mock("@/components/lean/shell/StatusLine", () => ({ StatusLine: () => <footer data-testid="s-line" />, PhoneBar: () => <nav data-testid="s-places" />, RISK_TEXT: () => "" }));
vi.mock("@/hooks/lean/useTokenDay", () => ({ useTokenDay: () => null }));
vi.mock("@/hooks/lean/useMarketIntent", () => ({ useMarketIntent: () => () => ({}) }));
vi.mock("@/hooks/lean/useStars", () => ({ useStars: () => ({ has: () => false, turn: () => {} }) }));
vi.mock("@/hooks/lean/addons/useLivePrice", async (orig) => {
  const actual = await orig<typeof import("@/hooks/lean/addons/useLivePrice")>();
  return { ...actual, useLivePrice: (it: { markPrice: bigint }) => ({ px: it.markPrice, state: "live" }), usePriceAge: () => ({ answered: 1, priced: 1, same: 1, atLeast: false }) };
});

import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { SeatTicket } from "@/components/lean/addons/SeatTicket";
import { shownOrder } from "@/components/lean/addons/seat-ticket/tell";
import { PhoneBar, closed } from "@/components/lean/app/trade/MarketBar";
import { useShownOrder } from "@/components/lean/addons/seat-ticket/shown";
import { useCloseSheet } from "@/components/lean/app/terminal/close-sheet";
import { Phone, sideShut } from "@/components/lean/app/terminal/Phone";
import { OrderSheet } from "@/components/lean/app/terminal/OrderSheet";
import { typedAt } from "@/components/lean/app/trade/page";
import { Segmented } from "@/components/lean/kit";
import { Shell } from "@/components/lean/shell/Shell";
import { limitsView } from "@/lib/engine/addons/views/limits";
import { fixtureLimits as F } from "../engine/addons/limits-fixture";

const U = 1_000_000n, P = F.market.markPrice, k = () => Keypair.generate().publicKey, at = k();
const limits = { ...F, cfg: { ...F.cfg, ceilX100: 500n, lLaunch: 500n }, market: { ...F.market, imBps: 2_000n, mmBps: 1_000n } };
const item = (o: object = {}) => ({
  address: at, label: "NEET", asset: "NEET", unitExp: 0, markPrice: P, bySeat: true,
  limitsInput: limits, limits: limitsView(limits), margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n },
  position: null, status: 0, funding: { kind: "none" }, trading: { stage: "ready", lpEquity: 1000n * U }, ...o,
}) as unknown as MarketItem;

const held = (side: "long" | "short", size: bigint, health?: object) => ({
  address: at,
  seat: { asked: false, askTime: 0n, askSlot: 0n, keys: [], portfolio: at, seq: 1n },
  account: { equity: 100n * U, capital: 100n * U, lockedMargin: 0n, positions: [{ side, size, notional: (size * P) / U, pnl: 0n, health }] },
});

let sent: { w: unknown; cash: unknown }[];
const desk = (o: object = {}) => ({
  view: null, readError: null,
  lane: { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: 5n * U },
  mayTrade: false, knows: true, myKey: null, busy: null, status: null, byWallet: false, far: null, under: null,
  trade: async (w: unknown, cash: unknown) => { sent.push({ w, cash }); return true; },
  close: async () => true, askClose: async () => true, dropFar: () => {},
  ...o,
}) as unknown as SeatDesk;

const TicketPage = ({ d, it: it0 = item(), onClose }: { d: SeatDesk; it?: MarketItem; onClose?: () => void }) => {
  const [buys, setBuys] = useState(true);
  return <SeatTicket it={it0} d={d} buys={buys} setBuys={setBuys} onClose={onClose} />;
};
const el = (id: string) => screen.getByTestId(id) as HTMLInputElement & HTMLButtonElement;
const text = (id: string) => screen.queryByTestId(id)?.textContent ?? null;
const type = (v: string, id = "seat-money") => fireEvent.change(el(id), { target: { value: v } });

beforeEach(() => {
  sent = [];
  acc.wallet = k();
  acc.tokenBalance = 5_000n * U;
  acc.claims = 0;
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(() => [{}] as unknown as DOMRectList);
});
afterEach(() => {
  cleanup();
  __forgetTypedForTest();
  vi.restoreAllMocks();
});


const phone = (it0: MarketItem, o: object = {}) => {
  const p = { rows: [], markets: { items: [it0], refresh: async () => {} }, account: { wallet: acc.wallet } } as never;
  return <Phone bar={{ it: it0, list: [it0], all: [it0], wallet: null, nameOf: () => "NEET" }} it={it0} d={desk()} p={p} wallet="w" notices={<p data-testid="lean-token-flags">This token: mint authority</p>} chart={<div />}
    ruler={() => <div />} ticket={<input aria-label="Amount" />} info={<div />} buys setBuys={() => {}} closing={false} onClose={() => {}} {...o} />;
};
const HALTED = { halted: true }, AWAY = { alive: 0, away: true, slot: 1000n, prices: [], capUsd: 10_000n * U, minUsd: 5n * U };

describe("a price on chain that has not caught up", () => {
  it("shuts no market whose orders go to the price servers: the phone trades as the desk does", () => {
    const far = item({ priceCheck: "far" });
    render(<TicketPage d={desk()} it={far} />); type("50"); expect(el("seat-submit").disabled).toBe(false); cleanup();
    expect(closed(far)).toBe(false); render(phone(far)); expect([el("phone-long").disabled, el("phone-short").disabled]).toEqual([false, false]);
  });
  it("shuts one that has no price servers, and an old price or a halt shuts each", () => { expect([item({ priceCheck: "far", bySeat: false }), item({ priceCheck: "old" }), item(HALTED)].map(closed)).toEqual([true, true, true]); });
});

describe("servers that answer without a price", () => {
  it("say so in the order box, with the way out by the wallet, and not only behind Close", () => {
    render(<TicketPage onClose={() => {}} d={desk({ view: held("long", U), mayTrade: true, lane: { alive: 3, away: false, slot: 1000n, prices: [], capUsd: 10_000n * U, minUsd: 5n * U } })} />);
    expect(text("seat-stuck")).toContain("There is no live price right now"); expect(text("seat-ask-close")).toBe("Close with your wallet");
  });
  it("are no reason for the whole box while there is a price: one line", () => { render(<TicketPage onClose={() => {}} d={desk({ view: held("long", U), mayTrade: true })} />); expect(screen.queryByTestId("seat-open-line")).not.toBeNull(); expect(screen.queryByTestId("seat-stuck")).toBeNull(); });
});

describe("why nothing can be opened, with an empty wallet", () => {
  const seen = () => !screen.getByTestId("seat-stop").className.includes("sr-only");
  it.each([["halted", item(HALTED), desk()], ["an old price", item({ priceCheck: "old" }), desk()], ["fast trading is down", item(), desk({ lane: AWAY })]])("is in sight beside Get test USDC: %s", (_, it0, d) => {
    acc.tokenBalance = 0n; render(<TicketPage d={d} it={it0} />); expect(text("seat-faucet")).toBe("Get test USDC"); expect(seen()).toBe(true);
  });
  it("the halted price feed is named in sight with money too: the button only says that opening is paused", () => { render(<TicketPage d={desk()} it={item(HALTED)} />); expect(text("seat-submit")).toBe("Opening is paused"); expect(text("seat-stop")).toContain("price feed is halted"); expect(seen()).toBe(true); });
  it("that the wallet is empty is not said twice", () => { acc.tokenBalance = 0n; render(<TicketPage d={desk()} />); type("50"); const s = screen.queryByTestId("seat-stop"); expect(!s || s.className.includes("sr-only")).toBe(true); });
});

describe("fast trading is down, with a position", () => {
  const inSight = () => { const e = screen.getByTestId("seat-away"), x = e.cloneNode(true) as HTMLElement; x.querySelectorAll(".sr-only").forEach((y) => y.remove()); return x.textContent; }, mine = () => ({ view: held("long", U), mayTrade: true, lane: AWAY });
  it("is in sight beside it when the button says something else", () => { acc.tokenBalance = 0n; render(<TicketPage d={desk(mine())} onClose={() => {}} />); expect(text("seat-faucet")).toBe("Get test USDC"); expect(inSight()).toContain("Fast trading is down"); });
  it("is said once when the button says it, and nothing is offered that cannot go", () => {
    const cap = 200n * U, r = render(<TicketPage d={desk({ ...mine(), lane: { ...desk().lane, capUsd: cap } })} onClose={() => {}} />); type("4000"); expect(screen.queryByTestId("seat-use-less")).not.toBeNull();
    r.rerender(<TicketPage d={desk({ ...mine(), lane: { ...AWAY, capUsd: cap } })} onClose={() => {}} />); expect(screen.queryByTestId("seat-use-less")).toBeNull(); expect(text("seat-submit")).toBe("Fast trading is down"); expect(inSight()).not.toContain("Fast trading is down");
  });
});

describe("too much money for the room, with a position", () => {
  const cap = 200n * U, page = (lane: object, o: object = {}) => <TicketPage onClose={() => {}} d={desk({ view: held("long", U), mayTrade: true, lane: { ...lane, capUsd: cap }, ...o })} />;
  it.each([["the servers are away", AWAY], ["the page connects", { ...AWAY, unknown: true }]])("while %s: why in sight, and no figure of an order", (_, lane) => {
    const r = render(page(desk().lane)); type("4000"); expect(screen.queryByTestId("seat-use-less")).not.toBeNull(); r.rerender(page(lane));
    expect(text("seat-stop")).toContain("There is room for less"); expect(screen.getByTestId("seat-stop").className).not.toContain("sr-only"); expect(text("seat-pays")).toBe("–"); expect(text("seat-size")).not.toContain("$4");
  });
  it("turning round is not told of while nothing can go", () => {
    const wide = (lane: object) => <TicketPage onClose={() => {}} d={desk({ view: held("long", U), mayTrade: true, lane })} />, r = render(wide(desk().lane));
    fireEvent.click(el("seat-side-short")); type("150", "seat-size-input"); expect(text("seat-flip")).not.toBeNull(); r.rerender(wide(AWAY)); expect(text("seat-flip")).toBeNull();
  });
  it("closing a part while they are away names no rest", () => {
    const r = render(page(desk().lane)); fireEvent.click(el("seat-side-short")); type("50", "seat-size-input"); expect(text("seat-rest")).toContain("$50"); r.rerender(page(AWAY)); expect(text("seat-rest")).not.toContain("$");
  });
});

describe("a low window", () => {
  it("still has the token's warning in the sheet, and only that", () => {
    vi.stubGlobal("visualViewport", Object.assign(new EventTarget(), { height: 460, offsetTop: 0 }));
    render(phone(item({ mint: k().toBase58(), flags: ["mint"] }), { notices: <p data-testid="other">Price last updated</p> })); fireEvent.click(el("phone-long")); expect(el("ticket-sheet").contains(screen.getByTestId("lean-token-flags"))).toBe(true); expect(screen.queryByTestId("other")).toBeNull(); vi.unstubAllGlobals();
  });
});

describe("the sheet of the close", () => {
  it("opens for a question about a far price, and shutting it is a no", () => {
    const drop = vi.fn(), seat = (far: object | null) => ({ status: null, far, dropFar: drop }) as never, r = renderHook(({ far }) => useCloseSheet(seat(far), true), { initialProps: { far: null as object | null } });
    act(() => r.result.current.open()); act(() => r.result.current.shut()); expect(drop).not.toHaveBeenCalled(); r.rerender({ far: { share: 100 } }); expect(r.result.current.closing).toBe(true);
    act(() => r.result.current.shut()); expect(drop).toHaveBeenCalledTimes(1); expect(r.result.current.closing).toBe(false); r.rerender({ far: null }); expect(r.result.current.closing).toBe(false);
  });
});

describe("the order sheet of a phone", () => {
  it("keeps the warnings about the token in sight while money is typed, once", () => {
    render(phone(item())); expect(screen.getAllByTestId("lean-token-flags")).toHaveLength(1); fireEvent.click(el("phone-long"));
    const all = screen.getAllByTestId("lean-token-flags"); expect(all).toHaveLength(1); expect(el("ticket-sheet").contains(all[0]!)).toBe(true);
  });
  it.each([["deposit", "Your money is behind your position."], ["withdraw", "Sent."], ["remove", "Removed."]])("stays after money or a browser: %s", (busy, said) => {
    const r = render(phone(item())); fireEvent.click(el("phone-long")); r.rerender(phone(item(), { d: desk({ busy }) })); r.rerender(phone(item(), { d: desk({ status: { tone: "good", text: said } }) })); expect(el("ticket-sheet").hidden).toBe(false);
  });
  it("goes when an order is filled, also after money was added before it", () => {
    const r = render(phone(item(), { d: desk({ busy: "deposit" }) })); fireEvent.click(el("phone-long")); r.rerender(phone(item(), { d: desk({ busy: "buy" }) })); expect(el("ticket-sheet").hidden).toBe(false);
    r.rerender(phone(item(), { d: desk({ status: { tone: "good", stage: "filled", text: "Long at 1" } }) })); expect(el("ticket-sheet").hidden).toBe(true);
  });
  it("names its close button as its own, and what it covers cannot be reached", () => {
    const Page = ({ tight, open = true }: { tight: boolean; open?: boolean }) => <Shell><OrderSheet open={open} tight={tight} title="Long NEET" onClose={() => {}}><input aria-label="Amount" /></OrderSheet></Shell>;
    const r = render(<Page tight={false} />), off = () => ["s-notices", "s-top", "s-line", "s-places"].filter((x) => el(x).hasAttribute("inert"));
    expect(el("ticket-sheet").getAttribute("aria-owns")).toBe(el("ticket-sheet-close").id); expect(el("ticket-sheet-close").id).not.toBe("");
    expect(off()).toEqual(["s-line", "s-places"]); r.rerender(<Page tight />); expect(off()).toEqual(["s-notices", "s-top", "s-line", "s-places"]); expect(el("skip-order").hasAttribute("inert")).toBe(false);
    r.rerender(<Page tight={false} open={false} />); expect(off()).toEqual([]);
  });
  it("the first stop of the Tab key leads to its two buttons while it is shut", () => {
    render(<Shell><div data-testid="ticket-sheet" hidden><div id="order"><input /></div></div><div data-testid="lean-order-bar"><button disabled>Long is full</button><button data-testid="short">Short</button></div></Shell>);
    fireEvent.click(el("skip-order")); expect(document.activeElement).toBe(el("short"));
  });
});

describe("the smallest order", () => {
  it("is the same on the phone's buttons and in the box while the servers have not named one", () => {
    const thin = item({ coreState: { maxOi: 30_000n, oiLong: 0n, oiShort: 0n } }), lane = { alive: 3, away: false, slot: 1000n, prices: [P, P, P], capUsd: 10_000n * U, minUsd: null };
    render(<TicketPage d={desk({ lane })} it={thin} />); type("2"); expect(el("seat-submit").disabled).toBe(false); expect(sideShut(thin, lane, true, undefined)).toBeNull();
  });
});

describe("the ruler", () => {
  const order = (o: object) => shownOrder(item(), true, {
    per: 1n, sending: false, q: 10_000n, added: 10_000n, held: 0n, after: { left: 10n * U, levX100: 100n, value: 10n * U }, all: { left: 10n * U, levX100: 100n, value: 10n * U }, liq: P / 2n,
    cost: { px: P, usd: 10_000n, totalBps: 10n, spreadBps: 5n, crowdBps: 0n, feeBps: 5n, offBps: 5n, opens: true }, gate: { quote: null, block: null }, x: 1, range: null, chosen: 10n * U, preview: () => null, setLever: () => {},
    box: { locked: false }, adds: true, goes: true, moneyBox: { less: null }, view: null, comes: undefined, pos: undefined, ...o } as never).order;
  it("shows where an order gets in and ends only when a press would send it", () => {
    expect([order({}).stage, order({ goes: false }).stage]).toEqual(["typed", "none"]); expect(order({ goes: false }).liq).toBeNull();
  });
  it("is told so by the box: not for too small an order, nor while fast trading is down; while the page connects the figures stand", () => {
    const Ruler = () => <i data-testid="ruler">{useShownOrder(at.toBase58())?.stage ?? "nothing"}</i>, page = (d: SeatDesk) => <><TicketPage d={d} /><Ruler /></>;
    const r = render(page(desk())); type("50"); expect(text("ruler")).toBe("typed"); type("2"); expect(text("ruler")).toBe("none"); type("50"); r.rerender(page(desk({ lane: AWAY }))); expect(text("ruler")).toBe("none");
    r.rerender(page(desk({ lane: { ...AWAY, unknown: true } }))); expect(text("ruler")).toBe("typed"); expect(text("seat-size")).toContain("$");
  });
  it("and the box have no figures of an order while fast trading is down", () => {
    const r = render(<TicketPage d={desk()} />); type("50"); expect(text("seat-liq")).not.toMatch(/^Liquidated at–|^–$/); expect(text("seat-size")).toContain("$"); r.rerender(<TicketPage d={desk({ lane: AWAY })} />);
    expect(text("seat-size")).not.toContain("$"); expect(text("seat-liq")).not.toMatch(/\d/);
  });
});

describe("the page without an address", () => {
  it("opens again where an amount was typed, but not on a market that is over or on no list", () => {
    const of: Record<string, MarketItem> = { live: item(), halted: item(HALTED), over: item({ status: 2 }), off: item({ unlisted: true }) };
    expect(["live", "halted", "over", "off", "unread"].map((x) => typedAt(x, (a) => of[a]))).toEqual(["live", "halted", null, null, "unread"]); expect(typedAt(null, () => null)).toBeNull();
  });
});

describe("what the eye needs", () => {
  it("the ring on green and on red has the colour of the word, not purple", () => {
    render(<Segmented label="Side" value="long" onChange={() => {}} options={[{ id: "long", label: "Long", tone: "long", testid: "L" }, { id: "short", label: "Short", tone: "short", testid: "S" }]} />); expect(el("L").className).toContain("outline-current!"); expect(el("S").className).not.toContain("outline-current!");
  });
  it("on a phone the name of a market that is shut has the room of its leverage", () => {
    const bar = (it0: MarketItem) => <PhoneBar it={it0} list={[it0]} all={[it0]} wallet={null} nameOf={() => "NEET"} />, r = render(bar(item())); expect(text("lean-market-select-open")).toMatch(/×/); r.rerender(bar(item(HALTED))); expect(text("lean-market-select-open")).not.toMatch(/×/);
  });
});
