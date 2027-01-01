// @vitest-environment happy-dom
/** A holder's way to a market's insurance fund, what the stake box says to them, and the SOL a wallet must hold before a stake or a first order. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { Keypair, PublicKey } from "@solana/web3.js";
import { MODULE_INS_RECEIPT_SIZE, PORTFOLIO_SIZE } from "@percolator/lean";
import { tradingStateOf } from "@/lib/engine/addons/views/enable";
import { visibleItems, type MarketItem } from "@/lib/engine/addons/views/read";
import { openMoney } from "@/lib/engine/addons/token-launch/explain";
import { fixtureLimits } from "./limits-fixture";

const h = vi.hoisted(() => ({ items: [] as unknown[], funds: [] as unknown[], stakes: [] as unknown[], unread: 0, /** what a look at these addresses finds, where it is not what the whole list finds */ at: null as null | ((keys: string[]) => Promise<{ funds: unknown[]; unread: number }>), asked: [] as string[][] }));
const U = 1_000_000n, key = () => Keypair.generate().publicKey, me = key(), maker = key(), one = key(), two = key();
/** the chain as the starting-stake rule reads it: this wallet has made no settings here, and the market runs */
const RISK = key();
const conn = { getSlot: async () => 1_000, getMultipleAccountsInfo: async () => [null, { owner: me, data: Buffer.alloc(1) }, null], getAccountInfo: async () => null };
const ctx = { conn, dep: { risk: { program: RISK } }, lean: { deployment: { programs: { percolator: me, insuranceModule: me }, dex: me }, client: { vaultAccounts: async () => ({ mint: me }) } } } as never;
vi.mock("@percolator/lean", async (orig) => ({ ...(await orig<object>()), parseMarket: () => ({ status: 0, oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, activeLegs: 0n, lastOracleSlot: 1_000n }) }));
vi.mock("@/lib/engine/indexer-url", () => ({ indexerUrl: () => null }));
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {}, replace: () => {} }), usePathname: () => "/stake" }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: me, connected: true }), useConnectionCompat: () => ({ connection: null }) }));
vi.mock("@/lib/engine/addons/buffer", async (orig) => ({ ...(await orig<object>()), readBuffer: async () => ({ money: 200n * U, closed: false, withdrawDelaySlots: 150n, cooldownSlots: 0n }) }));
vi.mock("@/lib/engine/addons/my-money", () => ({ readBuffers: async () => h.stakes }));
vi.mock("@/lib/engine/addons/views/stake", async (orig) => ({ ...(await orig<object>()), readFunds: async (_c: unknown, keys: { toBase58(): string }[]) => { const of = keys.map((k) => k.toBase58()); h.asked.push(of); return (h.at && (await h.at(of))) || { funds: (h.funds as { market: { toBase58(): string } }[]).filter((f) => of.includes(f.market.toBase58())), unread: h.unread }; } }));
vi.mock("@/lib/engine/addons/views/enable", async (orig) => ({ ...(await orig<object>()), readEnableChain: async () => { throw new Error("not read"); } }));
vi.mock("@/components/lean/app/pages/portfolio/names", () => ({ useNamed: () => (k: string) => ({ name: k === one.toBase58() ? "GIGA" : "NEET", mint: null, listed: true, per: 1n }) }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: {}, info: { quoteDecimals: 6 }, error: null, connection: {}, addons: { loaded: true, caps: {}, ctx, error: null } }),
  useLeanMarkets: () => ({ items: h.items, lpResults: [], pressCount: 0, busy: null, status: null, actionError: null, loaded: true, addonsError: null, error: null }),
  useLeanAccount: () => ({ actions: { busy: null }, wallet: me, quoteDecimals: 6, vault: null, tokenBalance: 500n * U, refresh: async () => {} }),
  useLeanAppFaucet: () => ({ enabled: false, busy: false, msg: null, claim: async () => {} }),
}));
import LeanStake from "@/components/lean/app/pages/LeanStake";
import { BufferBlock } from "@/components/lean/addons/BufferPanel";
import { LaunchDone } from "@/components/lean/addons/LaunchDone";
import { SeatTicket } from "@/components/lean/addons/SeatTicket";
import { SOL_FLOOR_LAMPORTS } from "@/lib/sol-floor";
import { RENT_PER_BYTE } from "@/lib/rent";
import type { SeatDesk } from "@/hooks/lean/addons/useSeat";

const item = (address: PublicKey, o: object = {}) => ({ address, label: "M", markPrice: 100n * U, funding: { kind: "none" }, relayCfg: PublicKey.default, limits: null, limitsInput: fixtureLimits, coreState: { buffer: 200n * U, maxOi: 10n ** 18n, oiLong: 0n, oiShort: 0n }, status: 0,
  riskCfg: maker, position: null, nowSlot: 300n, creator: maker, launchedBy: maker, record: key(), trading: tradingStateOf({ cfg: { lpAuth: maker }, lpEquity: 1_000n * U }), margins: { imBps: 5_000n, mmBps: 2_500n, tradeFeeBps: 10n }, ...o }) as unknown as MarketItem;
const fund = (market: PublicKey, money = 200n * U) => ({ market, money, shareBps: 1_600n, payer: null, withdrawDelaySlots: 150n, cooldownSlots: 0n, shut: null });
const wrap = (el: React.ReactElement) => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{el}</SWRConfig>);
const text = (id: string) => screen.queryByTestId(id)?.textContent ?? null, rows = () => screen.queryAllByTestId("fund-row").map((r) => r.getAttribute("data-market"));
/** the number a page names: rent, the floor of lib/tx.ts and room for the fee, said upwards in thousandths */
const needs = (bytes: number) => (Math.ceil(((bytes + 128) * RENT_PER_BYTE + SOL_FLOOR_LAMPORTS + 100_000) / 1e6) / 1e3).toFixed(3);

beforeEach(() => { h.items = [item(one), item(two)]; h.funds = [fund(one), fund(two, 1_000n)]; h.stakes = []; h.unread = 0; h.at = null; h.asked = []; window.history.replaceState(null, "", "/stake"); vi.stubGlobal("fetch", vi.fn(async () => new Response("{}"))); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("/stake", () => {
  it("has a search by name or address, which also finds a fund that holds under a cent", async () => {
    wrap(<LeanStake />); await waitFor(() => expect(rows()).toEqual([one.toBase58()]));
    const box = screen.getByTestId("fund-search");
    fireEvent.change(box, { target: { value: "neet" } }); expect(rows()).toEqual([two.toBase58()]);
    fireEvent.change(box, { target: { value: one.toBase58().slice(0, 12) } }); expect(rows()).toEqual([one.toBase58()]);
    fireEvent.change(box, { target: { value: "zzz" } }); expect(rows()).toEqual([]); expect(text("fund-none-found")).toBe("No fund matches “zzz”.");
    fireEvent.change(box, { target: { value: "" } }); expect(rows()).toEqual([one.toBase58()]);
  });
  it("opens the fund that its address names, and closing takes it out of the address", async () => {
    window.history.replaceState(null, "", `/stake?x=1&market=${two.toBase58()}`); wrap(<LeanStake />);
    await waitFor(() => expect(text("fund-box")).toContain("NEET insurance fund"));
    fireEvent.keyDown(screen.getByTestId("fund-box"), { key: "Escape" }); await waitFor(() => expect(screen.queryByTestId("fund-box")).toBeNull()); expect(window.location.search).toBe("?x=1");
  });
  it("an address with no fund says so; one that could not be read says that", async () => {
    window.history.replaceState(null, "", `/stake?market=${key().toBase58()}`); wrap(<LeanStake />);
    await waitFor(() => expect(text("stake-no-fund")).toBe("No insurance fund is found at the address in this link.")); expect(screen.queryByTestId("fund-box")).toBeNull(); cleanup();
    h.unread = 1; wrap(<LeanStake />); await waitFor(() => expect(text("stake-no-fund")).toBe("The fund in this link could not be read. Trying again."));
  });
  it("the box says what a holder gets: the share of both fees of what traders open, the trader's and the vault's", async () => {
    window.history.replaceState(null, "", `/stake?market=${one.toBase58()}`); wrap(<LeanStake />);
    await waitFor(() => expect(text("fund-gets")).toBe("16% of trading fees: about $0.32 for each $1,000 traders open, shared by all stakers."));
  });
  describe("a link to a fund that the list does not have", () => {
    const fresh = key(), at = fresh.toBase58(), link = () => window.history.replaceState(null, "", `/stake?market=${at}`);
    /** the list has one and two; the address in the link is read by itself */
    const alone = (f: () => Promise<{ funds: unknown[]; unread: number }>) => { h.at = async (keys) => (keys.length === 1 && keys[0] === at ? f() : { funds: h.funds, unread: 0 }); };
    it("is read by its address, and its box opens as soon as the list has its market", async () => {
      alone(async () => ({ funds: [fund(fresh)], unread: 0 })); link(); const page = () => <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><LeanStake /></SWRConfig>, r = render(page());
      await waitFor(() => expect(text("stake-no-fund")).toBe("The fund in this link is there. It opens here once its market is on this site's list.")); expect(h.asked).toContainEqual([at]); expect(rows()).toEqual([one.toBase58()]); expect(screen.queryByTestId("fund-box")).toBeNull();
      h.items = [item(one), item(two), item(fresh)]; h.funds = [fund(one), fund(two, 1_000n), fund(fresh)]; r.rerender(page());
      await waitFor(() => expect(text("fund-box")).toContain("insurance fund")); await waitFor(() => expect(text("buffer-total")).toBe("$200.00")); expect(screen.queryByTestId("stake-no-fund")).toBeNull();
      fireEvent.keyDown(screen.getByTestId("fund-box"), { key: "Escape" }); await waitFor(() => expect(screen.queryByTestId("fund-box")).toBeNull()); expect(window.location.search).toBe("");
    });
    it("of a market that has ended it says so, and not that the fund opens here later; on the list its box opens as ever", async () => {
      const over = { ...fund(fresh), shut: "ending" }; alone(async () => ({ funds: [over], unread: 0 })); link(); wrap(<LeanStake />);
      await waitFor(() => expect(text("stake-no-fund")).toBe("This market has ended: its insurance fund takes no new stake. A stake that you have in it is under Your stakes.")); expect(screen.queryByTestId("fund-box")).toBeNull(); cleanup();
      h.items = [item(one), item(two), item(fresh)]; h.funds = [fund(one), fund(two, 1_000n), over]; link(); wrap(<LeanStake />); await waitFor(() => expect(text("fund-box")).toContain("insurance fund")); expect(screen.queryByTestId("stake-no-fund")).toBeNull();
    });
    /** why a market is on no list, and what the page says of it */
    const OFF = [[{ unlisted: true }, "This market is not listed: its settings or its price feed could not be checked."], [{ unlisted: true, dear: true }, "This market is not listed: its terms can cost traders more than this app allows."],
      [{ unlisted: true, unlocked: true }, "This market is not listed: its creator's opening stake is not locked."], [{ trading: tradingStateOf({ cfg: { lpAuth: maker }, lpEquity: 0n } as never) }, "This market is not open."]] as const;
    const SAYS = " Its insurance fund does not open from a link. A stake that you have in it is under Your stakes. See the market's page", offList = (off: object) => { alone(async () => ({ funds: [fund(fresh)], unread: 0 })); h.items = visibleItems([item(one), item(two), item(fresh, off)], null); expect(h.items).toHaveLength(2); link(); };
    it.each(OFF.map(([off, why]) => [why, off] as const))("a market that this site keeps off its list: no box, but why, and the way to its own page: %s", async (why, off) => {
      offList(off); wrap(<LeanStake />); await waitFor(() => expect(text("stake-no-fund")).toBe(why + SAYS)); expect(screen.getByTestId("stake-its-page").getAttribute("href")).toBe(`/trade/${at}`);
      expect(screen.queryByTestId("fund-box")).toBeNull(); expect(screen.queryByTestId("fund-gets")).toBeNull();
    });
    it("... and who has a stake there still sees it, with its way out", async () => {
      for (const [off] of OFF) {
        h.stakes = [{ address: key(), receipt: { shares: 100n * U }, pool: { address: key(), market: fresh, marketId: 1n, withdrawDelaySlots: 150n, cooldownSlots: 0n, slot: 1_000n, cash: 100n * U, money: 100n * U, pool: { totalShares: 100n * U, dex: me }, closed: null }, worth: 100n * U, cooldownUntil: 0n, request: null }];
        offList(off); wrap(<LeanStake />); await waitFor(() => expect(text("stake-no-fund")).toContain("under Your stakes")); const mine = screen.getByTestId("buffer-stakes"); expect(mine.textContent).toContain("$100.00"); const out = [...mine.querySelectorAll("button")].find((b) => b.textContent === "Withdraw"); expect(out?.disabled).toBe(false); cleanup();
      }
    });
    /** the answers about the list's funds lack this one, and its own look finds it */
    const lacks = (unread: number) => { h.at = async (keys) => (keys.length === 1 && keys[0] === at ? { funds: [fund(fresh)], unread: 0 } : { funds: h.funds, unread }); link(); };
    it.each([["another's", maker], ["the reader's own", me]] as const)("a market that is on the list, %s, while the read of the funds lacks it: it is being read, nothing is said against it, and it opens by itself", async (_, creator) => {
      let short = true; h.items = [item(one), item(two), item(fresh, { creator, launchedBy: creator })]; h.at = async (keys) => (keys.length === 1 ? { funds: [fund(fresh)], unread: 0 } : { funds: short ? h.funds : [...h.funds, fund(fresh)], unread: 0 }); link(); wrap(<LeanStake />);
      await waitFor(() => expect(text("stake-no-fund")).toBe("The fund in this link is being read. It opens here by itself.")); expect(screen.queryByTestId("stake-its-page")).toBeNull(); expect(h.asked.filter((k) => k.length === 3).length).toBe(2); // the list's funds were asked for again at once
      short = false; cleanup(); wrap(<LeanStake />); await waitFor(() => expect(text("fund-box")).toContain("insurance fund")); expect(screen.queryByTestId("stake-no-fund")).toBeNull();
    });
    it("why a market is off the list is said only after everything that was asked was answered", async () => {
      h.items = visibleItems([item(one), item(two), item(fresh, { trading: tradingStateOf({ cfg: { lpAuth: maker }, lpEquity: 0n } as never) })], null); lacks(1); wrap(<LeanStake />);
      await waitFor(() => expect(text("stake-no-fund")).toBe("The fund in this link is being read. It opens here by itself.")); cleanup(); lacks(0); wrap(<LeanStake />); await waitFor(() => expect(text("stake-no-fund")).toContain("This market is not open."));
    });
    it("a market that stays off the list is asked about three times at the usual pace, then ten times slower", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        offList({ unlisted: true }); wrap(<LeanStake />); const looks = () => h.asked.filter((k) => k.length === 1).length, on = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
        await on(100); expect(looks()).toBe(1); await on(60_100); expect(looks()).toBe(2); await on(60_100); expect(looks()).toBe(3); await on(540_000); expect(looks()).toBe(3); await on(61_000); expect(looks()).toBe(4);
      } finally { vi.useRealTimers(); }
    });
    it("a stake in somebody else's market off the list: the sentence for its creator is not read to this wallet; to the creator it is", async () => {
      for (const creator of [maker, me]) {
        h.stakes = [{ address: key(), receipt: { shares: 100n * U }, pool: { address: key(), market: fresh, marketId: 1n, withdrawDelaySlots: 150n, cooldownSlots: 0n, slot: 1_000n, cash: 100n * U, money: 100n * U, pool: { totalShares: 100n * U, dex: me }, closed: null }, worth: 100n * U, cooldownUntil: 0n, request: null }];
        offList({ unlisted: true, creator, lpAuth: creator }); wrap(<LeanStake />); fireEvent.click(await screen.findByTestId("buffer-deposit")); await waitFor(() => expect(text("buffer-in-box")).toContain(creator === me ? "If you started this market" : "You can ask to withdraw at any time")); if (creator !== me) expect(text("buffer-in-box")).not.toContain("If you started this market"); cleanup();
      }
    });
    it("until that answer is in the page says that it looks; only the answer says that there is none", async () => {
      let answer!: (x: { funds: unknown[]; unread: number }) => void; alone(() => new Promise((ok) => { answer = ok; })); link(); wrap(<LeanStake />);
      await waitFor(() => expect(text("stake-no-fund")).toBe("Looking for the fund in this link…")); answer({ funds: [], unread: 0 });
      await waitFor(() => expect(text("stake-no-fund")).toBe("No insurance fund is found at the address in this link."));
    });
    it("a look that fails, or a fund that cannot be read, is no 'none'", async () => {
      for (const f of [async () => { throw new Error("no answer"); }, async () => ({ funds: [], unread: 1 })]) {
        alone(f); link(); wrap(<LeanStake />); await waitFor(() => expect(text("stake-no-fund")).toBe("The fund in this link could not be read. Trying again.")); expect(screen.queryByTestId("fund-box")).toBeNull(); cleanup();
      }
    });
    it("a fund of a market that no launch record of ours names opens no box either", async () => {
      alone(async () => ({ funds: [{ ...fund(fresh), shareBps: null }], unread: 0 })); link(); wrap(<LeanStake />);
      await waitFor(() => expect(text("stake-no-fund")).toContain("once its market is on this site's list")); expect(screen.queryByTestId("fund-box")).toBeNull();
    });
    it("an address that is no address asks nothing and finds nothing", async () => {
      window.history.replaceState(null, "", "/stake?market=abc"); wrap(<LeanStake />); await waitFor(() => expect(text("stake-no-fund")).toBe("No insurance fund is found at the address in this link.")); expect(h.asked.every((k) => k.length === 2)).toBe(true);
    });
  });
  it("a fund that takes no new stake says nothing of what a stake would earn", async () => {
    for (const shut of ["used", "ending", null]) {
      h.funds = [{ ...fund(one), shut }]; window.history.replaceState(null, "", `/stake?market=${one.toBase58()}`); wrap(<LeanStake />);
      await waitFor(() => expect(text("buffer-total")).toBe("$200.00")); expect(screen.queryByTestId("fund-gets") === null, `${shut}`).toBe(shut !== null); cleanup();
    }
  });
});

describe("the stake box", () => {
  const box = (others?: boolean) => wrap(<BufferBlock ctx={ctx} wallet={me} market={one} balance={500n * U} others={others} />);
  it("a holder of somebody else's market is not read the creator's sentence", async () => {
    box(true); await waitFor(() => expect(screen.getByTestId("buffer-add-submit")).toBeTruthy());
    expect(document.body.textContent).toContain("You can ask to withdraw at any time"); expect(document.body.textContent).not.toContain("If you started this market");
  });
  it("where the creator is not known, or is this wallet, it stays", async () => {
    box(); await waitFor(() => expect(screen.getByTestId("buffer-add-submit")).toBeTruthy());
    await waitFor(() => expect(document.body.textContent).toContain("If you started this market"));
  });
  it("names the SOL before the first stake, above the button: what the wallet must hold, then what comes back", async () => {
    box(true); const rent = (Math.ceil(((MODULE_INS_RECEIPT_SIZE + 128) * RENT_PER_BYTE) / 1e6) / 1e3).toFixed(3);
    await waitFor(() => expect(text("buffer-sol")).toBe(`Your wallet needs ${needs(MODULE_INS_RECEIPT_SIZE)} SOL to stake. About ${rent} SOL of it holds your receipt and comes back when you withdraw all of your stake.`));
    expect(screen.getByTestId("buffer-sol").compareDocumentPosition(screen.getByTestId("buffer-add-submit")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe("the ways in", () => {
  it("the open market's page after a launch links to its fund", () => {
    wrap(<LaunchDone ctx={ctx} market={one.toBase58()} creator={null} split={null} onAgain={() => {}} launched={{ mint: me.toBase58(), symbol: "GIGA", token: null, exact: true, oiCapUsd: null, choices: { spreadBps: 100n, lpAmount: 1_000n * U, bufAmount: 200n * U } }} />);
    const link = screen.getByTestId("done-stake"); expect(link.textContent).toBe("Holders can stake"); expect(link.getAttribute("href")).toBe(`/stake?market=${one.toBase58()}`);
    expect(link.parentElement!.textContent).toBe("Holders can stake in its insurance fund. They can lose their stake.");
  });
  const desk = (o: object = {}) => ({ view: null, readError: null, lane: { alive: 3, away: false, slot: 1000n, prices: [100n * U], capUsd: 10_000n * U, minUsd: 5n * U }, mayTrade: false, knows: true, myKey: null, busy: null, status: null, trade: async () => true, close: async () => true, ...o }) as unknown as SeatDesk;
  const ticket = (it0: MarketItem) => wrap(<SeatTicket it={{ ...it0, limits: { spreadBps: 100n, roomBuy: 100n * U, roomSell: 100n * U, maxLevX100: 500n } } as never} d={desk()} buys setBuys={() => {}} />);
  it("the market page has 'Stake' beside 'Insurance fund'; an ended market has none", () => {
    ticket(item(one)); const link = screen.getByTestId("pool-stake"); expect(link.textContent).toBe("Stake"); expect(link.getAttribute("href")).toBe(`/stake?market=${one.toBase58()}`); cleanup();
    ticket(item(one, { status: 2 })); expect(screen.queryByTestId("pool-stake")).toBeNull();
  });
  it("names the SOL before a first order: what the wallet must hold, then what comes back", () => {
    ticket(item(one)); fireEvent.change(screen.getByTestId("seat-money"), { target: { value: "50" } });
    expect(text("seat-rent")).toBe(`Your wallet needs ${needs(PORTFOLIO_SIZE)} SOL. About 0.009 SOL of it is used, most of it comes back`);
  });
});

describe("the figure for stakers", () => {
  it("is the fund's part in what Details count for one opening", () => {
    expect(openMoney(1_000n * U, 0n, { protocolBps: 2_000n, bufferBps: 1_600n, liquidityBps: 4_800n }).buffer).toBe(320_000n); // the same $0.32 as the stake box says
  });
});
