/** what the market list shows under each tab and for a search (terminal/Rail.tsx railRows) */
import { describe, expect, it } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { byToken, folded, railRows } from "@/components/lean/app/terminal/Rail";
import type { MarketItem } from "@/lib/engine/addons/views/read";

const k = () => Keypair.generate().publicKey, me = k();
const at = (s: string) => new PublicKey(s);
const mk = (name: string, o: object = {}) => ({ address: k(), label: name, asset: name, riskCfg: k(), status: 0, position: null, ...o }) as unknown as MarketItem;
const ray = mk("RAY", { launchSlot: 10n, address: at("So11111111111111111111111111111111111111112"), mint: "MintOfRay111" });
const stray = mk("STRAY", { launchSlot: 30n });
const held = mk("BONK", { launchSlot: 20n, position: { side: "long", notional: 1n } });
const mine = mk("PEPE", { creator: me });
const funded = mk("WIF", { lpAuth: me });
const money = mk("JUP", { seat: { account: { equity: 5n } } });
const ended = mk("OLD", { status: 1, launchSlot: 99n, displaySymbol: "1000OLD" });
const all = [stray, ray, held, mine, funded, money, ended], live = [held, ray];
const rows = (tab: Parameters<typeof railRows>[0], find = "", o: { wallet?: PublicKey | null; stars?: MarketItem[] } = {}) =>
  railRows(tab, find, { live, all, wallet: o.wallet === undefined ? me : o.wallet, starred: (x) => (o.stars ?? []).some((s) => s.address.toBase58() === x), nameOf: (it) => (it === mine ? "Frog coin" : it.asset!) }).map((x) => x.label);

describe("railRows", () => {
  it("hot is the page's own choice of markets, in its order", () => expect(rows("hot")).toEqual(["BONK", "RAY"]));
  it("new is the trading markets with a launch time, youngest first; an ended one is not new", () => expect(rows("new")).toEqual(["STRAY", "BONK", "RAY"]));
  it("yours is a position, a launch, liquidity or money here; without a wallet only the position", () => {
    expect(rows("yours")).toEqual(["BONK", "PEPE", "WIF", "JUP"]);
    expect(rows("yours", "", { wallet: null })).toEqual(["BONK", "JUP"]);
  });
  it("stars is what was starred, and nothing when nothing is", () => {
    expect(rows("stars", "", { stars: [money, ended] })).toEqual(["JUP", "OLD"]);
    expect(rows("stars")).toEqual([]);
  });
  it("a search looks in all markets, whatever the tab: by name and symbol, what starts with the letters first", () => {
    expect(rows("stars", " ray ")).toEqual(["RAY", "STRAY"]);
    expect(rows("hot", "frog")).toEqual(["PEPE"]);
    expect(rows("hot", "1000ol")).toEqual(["OLD"]);
  });
  it("finds a market by the start of its address or of its token's address, not by their middle", () => {
    expect(rows("hot", "So1111")).toEqual(["RAY"]);
    expect(rows("hot", "mintofray")).toEqual(["RAY"]);
    expect(rows("hot", "ofray")).toEqual([]);
  });
});

describe("markets of one token", () => {
  const pool = (n: number, name = "NEET") => mk(name, { mint: `mint-${name}`, limitsInput: { lpEquity: BigInt(n) } });
  const small = pool(1), big = pool(900), other = pool(50, "RAY2");
  it("stand together where the first of them stood, the largest pool on top", () => {
    expect(byToken([small, other, big]).map((x) => [x.it, x.more, x.twin])).toEqual([[big, false, true], [small, true, true], [other, false, false]]);
  });
  const six = [6, 5, 4, 3, 2, 1].map((n) => pool(n)), list = byToken([...six, other]);
  const said = (l: ReturnType<typeof folded>) => l.map((x) => ("token" in x ? `+${x.hidden}` : `${x.it.asset}${x.it.limitsInput!.lpEquity}`));
  it("beyond three they fold into one line, which opens; the next token keeps its place", () => {
    expect(said(folded(list, new Set(), () => false))).toEqual(["NEET6", "NEET5", "NEET4", "+3", "RAY250"]);
    expect(said(folded(list, new Set(["mint-NEET"]), () => false))).toHaveLength(7);
  });
  it("the open or held one is never folded away, and a single row is not hidden behind a line", () => {
    expect(said(folded(list, new Set(), (x) => x === six[5]))).toEqual(["NEET6", "NEET5", "NEET4", "NEET1", "+2", "RAY250"]);
    expect(said(folded(byToken(six.slice(0, 4)), new Set(), () => false))).toEqual(["NEET6", "NEET5", "NEET4", "NEET3"]);
  });
});
