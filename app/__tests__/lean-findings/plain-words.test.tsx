// @vitest-environment happy-dom
/**
 * What the app tells a visitor about money and risk is what the programs and the price servers do. One row for each sentence that said too much (or too little), read where a user reads it.
 */
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi, onTestFinished } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
const acc = vi.hoisted(() => ({ wallet: null as unknown, tokenBalance: 5_000_000_000n as bigint | null }));
const up = vi.hoisted(() => ({ live: true }));
vi.mock("@/hooks/lean/addons/useProgramRules", () => ({ useProgramRules: () => ({ lock: up.live, newShares: up.live, again: () => {} }) }));
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/trade/abc" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null, connected: false }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/components/lean/app/LeanAppProvider", async (orig) => ({
  ...(await orig<typeof import("@/components/lean/app/LeanAppProvider")>()),
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx: null, error: null } }),
  useLeanMarkets: () => ({ items: [], failing: false, busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null }),
  useLeanAccount: () => ({ ...acc, actions: { busy: null }, quoteDecimals: 6, vault: null, account: null, refresh: async () => {} }),
  useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }),
}));
vi.mock("@/components/lean/app/pages", () => ({ LeanHomeMarkets: () => null }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => <button>Connect</button> }));
import { __forgetTypedForTest } from "@/hooks/lean/useTypedAmount";
import { SeatClose, SeatMoney, SeatTicket } from "@/components/lean/addons/SeatTicket";
import { LaunchRisk } from "@/components/lean/addons/LaunchSettings";
import { LaunchDone } from "@/components/lean/addons/LaunchDone";
import { MarketInfo } from "@/components/lean/app/trade/MarketInfo";
import { MarketFigures } from "@/components/lean/app/terminal/InfoSheet";
import { EntryNow, HealthWord, ProfitParts, positionCols } from "@/components/lean/app/terminal/Positions";
import { ChartKey } from "@/components/lean/app/trade/chart/ChartKey";
import { LeanHome } from "@/components/lean/app/pages/LeanHome";
import LeanTry from "@/components/lean/app/pages/LeanTry";
import { TopBar } from "@/components/lean/shell/TopBar";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";
import type { MarketItem } from "@/lib/engine/addons/views/read";
import { ASK_GONE, ASK_LIMIT, PAST_LIMIT, codeText } from "@/lib/engine/addons/seat/words";
import { beforeDepositLine } from "@/lib/engine/addons/views/lp-withdraw";
import { START_BACK } from "@/lib/engine/addons/views/start-money";
import { programSentence } from "@/lib/engine/program-errors";
import { DROP_SLOTS } from "@/lib/engine/addons/seat/way-out";
import { limitsView } from "@/lib/engine/addons/views/limits";
import { fixtureLimits } from "../engine/addons/limits-fixture";

const U = 1_000_000n, k = () => Keypair.generate().publicKey, me = k(), at: PublicKey = k(), P = fixtureLimits.market.markPrice;
const item = (o: object = {}) => ({ address: at, label: "RAY", asset: "RAY", markPrice: P, limitsInput: { ...fixtureLimits, book: true }, limits: limitsView(fixtureLimits), margins: { imBps: 2000n, mmBps: 1000n, tradeFeeBps: 10n },
  funding: { kind: "none" }, trading: { stage: "ready" }, bySeat: true, smoothed: true, record: k(), ...o }) as unknown as MarketItem;
const seat = (size = 0n) => ({ address: at, seat: { asked: false, askTime: 0n, askSlot: 990n, ownSlot: 990n, askQty: 1n << 63n, keys: [], portfolio: at, seq: 3n }, account: { equity: 500n * U, capital: 500n * U, lockedMargin: size ? 100n * U : 0n, positions: size ? [{ side: "long", size, notional: (size * P) / U, pendingFunding: 0n, market: at }] : [] } });
const lane = (prices: bigint[]) => ({ alive: 3, away: false, slot: 1000n, prices, capUsd: 10_000n * U, minUsd: 5n * U });
const desk = (o: object = {}) => ({ view: null, readError: null, lane: lane([P, P, P]), mayTrade: false, knows: true, myKey: null, busy: null, status: null, far: null, stuck: false, under: null,
  trade: async () => true, enter: async () => true, leave: async () => true, close: async () => true, askClose: async () => true, removeKey: async () => true, settleClose: async () => true, dropClose: async () => true, clear: async () => true, end: async () => true, dropFar: () => {}, ...o }) as unknown as SeatDesk;
const page = () => document.body.textContent!.replace(/\s+/g, " ");
const text = (id: string) => screen.getByTestId(id).textContent!;
const FILLS = "ills at the price that is worst for you: the price servers' or the market's own.";

beforeEach(() => { acc.wallet = me; vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", "devnet"); });
afterEach(() => { cleanup(); __forgetTypedForTest(); window.localStorage.clear(); vi.unstubAllEnvs(); });

describe("money that is not real, and money that can be lost", () => {
  it("1: the chip says test money on every width, also where the page has no line about risk (the trade page on a phone)", () => {
    render(<TopBar />); const chip = screen.getByTestId("devnet-chip"); expect(chip.textContent).toMatch(/test money/i);
    const says = [...chip.querySelectorAll("*")].filter((x) => /test money/i.test(x.textContent!)); expect(says).toHaveLength(1); expect(says[0]!.className).not.toMatch(/hidden|sr-only/);
    fireEvent.click(chip); expect(within(screen.getByTestId("devnet-note")).getByRole("link", { name: "Get test money" }).getAttribute("href")).toBe("/faucet");
  });
  it("1: the chip is no wider for it below a desktop's width: 'Devnet' keeps its place unseen, the words stand over it, and only the smallest phones have the way to test money behind it", () => {
    render(<TopBar />); const [net, says] = [...screen.getByTestId("devnet-chip").children] as HTMLElement[], has = (e: HTMLElement, ...c: string[]) => c.forEach((x) => expect(e.className.split(" "), x).toContain(x));
    expect(net!.textContent).toBe("Devnet"); has(net!, "max-lg:invisible"); expect(net!.className).not.toMatch(/hidden|absolute|text-/); has(says!, "max-lg:absolute", "max-lg:w-min", "max-lg:whitespace-normal"); has(screen.getByTestId("devnet-chip"), "max-lg:relative");
    // under 359 px there is no room for the link beside the menu button: it is behind the chip there (row above), and hidden on no other phone
    expect(screen.getByTestId("phone-faucet").className.split(" ").filter((c) => /hidden$/.test(c))).toEqual(["md:hidden", "max-[359px]:hidden"]);
  });
  it("2: the start page promises nothing about risk: not audited, and it can be reset", () => {
    render(<LeanHome />); expect(page()).not.toMatch(/no risk|freely/i); expect(page()).toContain("It is not audited, and test markets can be reset at any time.");
  });
  it("real money or not: the start page, the line under every page and the risk page say the same, and none warns of money one cannot lose", async () => {
    const { RISK_TEXT } = await import("@/components/lean/shell/StatusLine"), { READ_FIRST, RISK_SECTIONS } = await import("@/components/lean/app/pages/LeanEarnRiskText"); render(<LeanHome />);
    expect(screen.getByTestId("landing-devnet-line").textContent).toContain("Nothing here is real money."); expect(RISK_TEXT()).toBe("Test money only, no real money. Not audited: you can lose all of it.");
    expect(READ_FIRST).toMatch(/^This site runs on Solana devnet with test money only: nothing you put in here is real money, and you can lose all of it\./); expect(JSON.stringify([READ_FIRST, RISK_SECTIONS])).not.toMatch(/cannot (afford to )?lose/);
  });
  it("which tokens can have a market is in view on /create before a token is picked: Mainnet, how old, how deep", async () => {
    const { CreateStart } = await import("@/components/lean/addons/CreateStart"); render(<CreateStart onPick={() => {}} hasMarket={() => false} latest={[]} />); const line = screen.getByTestId("start-which");
    expect(line.closest("details")).toBeNull(); expect(line.textContent).toBe("For tokens on Solana Mainnet that have traded for 24 hours or more, with at least $25,000 in their pools. A token made on devnet does not work: the price comes from Mainnet pools. Your market itself runs on devnet, with test money.");
  });
  it("3: money added to a position can be lost with it", () => {
    render(<SeatMoney d={desk({ view: seat(10n * U), mayTrade: true })} it={item()} />); fireEvent.click(screen.getByTestId("seat-money-open"));
    expect(page()).toContain("You can lose it too: what is left comes back when you close."); expect(page()).not.toMatch(/\. It comes back when you close/);
  });
  it("6: who may send orders from this browser can lose the money in this market, said where the approval is asked for", () => {
    render(<SeatTicket it={item()} d={desk()} buys setBuys={() => {}} />);
    expect(text("seat-consent")).toContain("only your wallet can. But whoever uses this browser can trade your money in this market, and lose it.");
  });
  it("a list of the browsers that may trade says what they can lose", () => {
    const s = seat(U); render(<SeatMoney d={desk({ view: { ...s, seat: { ...s.seat, keys: [{ key: k(), end: 9_999n }] } } })} it={item()} />);
    expect(text("seat-devices")).toContain("They can open and close positions here, and can lose your money in this market. Only your wallet can take money out.");
  });
  it("11: what comes back after a trade is what is left", () => { render(<LeanTry />); expect(text("lean-try-trade")).toContain("What is left goes back to your wallet."); expect(page()).not.toContain("The money goes back"); });
});

describe("how a position ends", () => {
  it("4: no page says that a spike cannot close a position, or that something is always left of it", () => {
    render(<MarketInfo it={item({ coreState: { ...fixtureLimits.market, maxOi: 1_000_000n * U, oiLong: 0n, oiShort: 0n, liqFeeBps: 50n } })} m={{ busy: null } as never} />);
    expect(text("info-protection")).toMatch(/A position can be liquidated once its money is under [\d.]+% of its size\. It is then closed 0\.50% worse than the market's price, or at the token's price if that is worse\. In a fast move nothing may be left of it\./);
    expect(text("info-protection")).toContain("A short spike is less likely to close yours, but it can."); expect(text("info-protection")).toContain("is checked at the market's own price, which moves a limited step at a time."); expect(text("lean-smoothing")).toBe("The market's own price moves a limited step at a time, so a short spike moves it less. It can lag a fast move.");
    expect(page()).not.toMatch(/spike cannot|before it can owe|Long-tail class|costs a [\d.]+% fee/);
  });
  it("4: nor do the figures of the market", () => {
    render(<MarketFigures it={item({ coreState: { ...fixtureLimits.market, maxOi: 1_000_000n * U, oiLong: 0n, oiShort: 0n, liqFeeBps: 50n } })} />); for (const b of screen.getAllByRole("button")) fireEvent.click(b);
    expect(page()).toContain("Liquidations are checked at it. They fill 0.50% worse than it, or at the token's price if that is worse. It follows the live price in steps"); expect(page()).toContain("a short spike is less likely to close yours, but it can."); expect(page()).not.toMatch(/spike cannot/);
  });
  it.each(["dex", "index", "mark"] as const)("4: the key of the chart says that liquidations are checked at the mark, not decided there: %s", (kind) => {
    render(<ChartKey kind={kind} />); for (const b of screen.getAllByRole("button")) fireEvent.click(b);
    expect(page()).toContain(kind === "mark" ? "Candles are Percolator's mark, the price liquidations are checked at." : "liquidations are checked at the mark, and profit is shown at the live price."); expect(page()).not.toMatch(/decided/);
  });
  it("4: nor does the price of a position on chain", () => {
    render(<EntryNow r={{ item: item(), entry: P, live: null } as never} per={1n} />); expect(screen.getByTestId("lean-position-mark").title).toMatch(/^On chain \S+: liquidations are checked at that one$/);
  });
  it("4: no text of the app is left that says a liquidation is decided at one price", () => {
    const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${d}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${d}/${e.name}`] : [])), all = ["components/lean", "lib/engine", "hooks/lean"].flatMap((d) => files(resolve(__dirname, "../..", d)));
    expect(all.length).toBeGreaterThan(200); expect(all.filter((f) => /liquidat\w*[^.;]{0,40}\bdecided\b|\bdecided\b[^.;]{0,20}liquidat/i.test(readFileSync(f, "utf8")))).toEqual([]);
  });
  it("7: beside 'no fee' stands at which price a close fills: on the market's page and behind the profit", () => {
    render(<MarketInfo it={item({ coreState: { ...fixtureLimits.market, maxOi: 1_000_000n * U, oiLong: 0n, oiShort: 0n, liqFeeBps: 50n } })} m={{ busy: null } as never} />); expect(text("info-cost")).toContain(`To close: no fee, no spread, no size cost. A close f${FILLS}`); cleanup();
    render(<ProfitParts p={{ net: 0n, priceMove: 0n, entryCost: 0n, fee: 0n, funding: 0n } as never} />); fireEvent.click(screen.getByTestId("lean-pnl-parts")); expect(page()).toContain(`Closing has no fee, no spread and no size cost. It f${FILLS}`);
  });
  it("10: each market stands alone: no word of an account's total or of other positions that would hold this one", () => {
    const h = { legIndex: 0, market: "m", side: "long", status: "ok", basis: "account", equity: 95_400_000n, maintenance: 7_120_000n, liquidatable: false, bankrupt: false, liqPrice: null, liqDistanceBps: null } as never;
    render(<><HealthWord h={h} />{positionCols({ closeOf: () => null, perOf: () => 1n }).find((c) => c.id === "liq")!.cell({ key: "k", name: "RAY", side: "long", health: h, mm: null, live: null } as never)}</>);
    fireEvent.click(screen.getByTestId("lean-health-more")); expect(page()).toContain("Only your money in this market counts. What you have in other markets does not protect this position.");
    fireEvent.click(screen.getByTestId("lean-liq-why")); expect(page()).toContain("This can change: funding you pay lowers the money behind it."); expect(page()).not.toMatch(/total margin|three fifths|other positions/);
  });
  it.each([["the servers refused it", [P, P, P], true, "usually in 10 to 20 seconds."], ["there is no live price", [], false, "as soon as there is one."]] as const)("a close asked with the wallet can leave a part open: %s", (_, prices, stuck, before) => {
    render(<SeatClose it={item()} d={desk({ view: seat(U), stuck, mayTrade: true, lane: lane([...prices]) })} />);
    expect(text("seat-stuck")).toContain(`${before} After a sharp move, or if the vault cannot take it all, all or a part of it can stay open: look at your position.`); expect(text("seat-stuck")).not.toContain("it closes all of it");
  });
  it("an asked close that ended without a fill names both reasons, not the limit alone", () => {
    for (const t of [PAST_LIMIT, ASK_GONE, ASK_LIMIT]) { expect(t).toContain("more than 10% worse than the market's price"); expect(t).toMatch(/past/); }
  });
  it("11: a close that is asked for can be cancelled when the page offers it, not ten seconds earlier", () => {
    expect((Number(DROP_SLOTS) * 400) / 1000).toBe(30); for (const t of [codeText(1042), programSentence(1042)]) { expect(t).toContain("already asked for"); expect(t).toContain("If you asked for it, you can cancel it after about 30 seconds"); expect(t).not.toContain("20 seconds"); }
  });
});

describe("what a creator reads", () => {
  it("a fund that is used up by losses closes the market; one that was withdrawn does not", () => {
    render(<LaunchRisk />); expect(text("launch-know")).toContain("If losses use it up, the market closes"); cleanup();
    render(<MarketInfo it={item({ coreState: { ...fixtureLimits.market, maxOi: 1_000_000n * U, oiLong: 0n, oiShort: 0n, liqFeeBps: 50n } })} m={{ busy: null } as never} />); expect(text("info-protection")).toContain("If losses use it up, the market closes"); expect(page()).not.toMatch(/runs out, the market closes/);
  });
  it("with the update's lock: the program holds the vault, and nothing says that only this site does", () => {
    render(<LaunchRisk />); expect(text("launch-know")).toContain("The money you start with stays in until 7 days after a public notice. That covers gains and money added later too."); expect(text("launch-know")).not.toMatch(/Keeping your starting money in is a rule of this site|with a few dollars/);
  });
  it("before the update: the starting money is held by this site and not by the program, and an old price holds nothing back", () => {
    up.live = false; onTestFinished(() => { up.live = true; }); // a site that ships before the program update
    // whose rule it is, is said of the starting money by name. "You cannot end a market that has a price" is the program's own rule (error 105): nothing about this site may follow it
    const own = "Keeping your starting money in is a rule of this site, not of the program. Your starting money comes back when the market has ended, or after a day without a price. You cannot end a market that has a price.";
    expect(START_BACK).toBe(own); expect(beforeDepositLine).toContain(`The money you start with stays in while the market is open. ${own}`); expect(beforeDepositLine.match(/rule of this site/g)).toHaveLength(1);
    render(<LaunchRisk locks={false} />); expect(text("launch-know")).toContain(own); expect(text("launch-know")).not.toMatch(/has a price\. (This|That|It) is a rule/); expect(beforeDepositLine).not.toContain("price is current");
  });
  it("8: no text of the app says in dollars or as a share how much a side can hold: only a figure that is worked out does", () => {
    const files = (d: string): string[] => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(`${d}/${e.name}`) : /\.tsx?$/.test(e.name) ? [`${d}/${e.name}`] : [])), bare = (f: string) => readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, " ");
    const SHARE = /(each side|a side|traders) (can|may) hold[^.]{0,80}(\bfifth\b|\btenth\b|\bhalf\b|\$\d)|(at least|at most|up to) \$\d+ a side/i; expect("each side can hold positions worth a fifth of your vault").toMatch(SHARE); expect("On devnet that gives at least $180 a side").toMatch(SHARE);
    expect(["components/lean", "lib/engine"].flatMap((d) => files(resolve(__dirname, "../..", d))).filter((f) => SHARE.test(bare(f)))).toEqual([]);
  });
  it("8: the list behind Details says what the room of a side depends on, and no figure", () => {
    render(<LaunchRisk />); expect(text("launch-know")).toContain("To limit that, traders can hold only so much on each side. How much depends on your vault and on the token's own pools, and is less after a loss. When a fifth of the vault is lost in a short time"); expect(text("launch-know")).not.toMatch(/hold positions worth/);
  });
  it("8: the price limit is the measured one and the rule's, not a round 10%", () => {
    render(<LaunchRisk />); expect(text("launch-know")).toMatch(/While positions are open, the price moved by up to 13\.4% in [^;]+ in our tests; the rule allows 14\.3%\./); expect(text("launch-know")).not.toContain("at most 10%");
  });
  it("8: the finished launch names no start that grows by the hour: devnet has none", () => {
    render(<LaunchDone ctx={{} as never} market={at.toBase58()} creator={null} split={null} onAgain={() => {}} launched={{ mint: k().toBase58(), symbol: "RAY", token: null, exact: true, oiCapUsd: 5_000, choices: { spreadBps: 200n, lpAmount: 10_000n * U, bufAmount: 200n * U, maxLevX100: 500n } }} />);
    expect(text("done-size")).toContain("$2,000 a side"); expect(text("done-size")).not.toMatch(/hour|starts at/);
  });
  it("9: a pushed price can take all of the vault, and a larger one is no safer", () => {
    render(<LaunchRisk />); expect(text("launch-loss-tests")).toBe("Worst test, price not pushed: lost $276 of $1,000. If somebody pushes the price, you can lose all of it.");
    expect(text("launch-know")).toContain("all of it can be lost, and a larger vault makes a push pay more."); expect(page()).not.toContain("even $1,000");
  });
});
