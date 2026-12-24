// @vitest-environment happy-dom
/**
 * Buffer deposits panel: the program's own terms (every line of the client's disclosure) are on screen BEFORE the deposit button, the typed amount
 * is quoted by the client's mintLines, and each way the quote refuses is named in plain words with the button disabled.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { CLOSED_TEXT, bt, refusalText, type BtCard } from "@/lib/engine/addons/btranche/tranche";
import type { BufferTrancheData } from "@/hooks/lean/addons/useBufferTranches";
import { BufferTrancheList, sharesFor } from "@/components/lean/addons/BufferTranchePanel";
import { ended } from "../ended";

const K = () => Keypair.generate().publicKey;
const DISC = ["Terms line one: the creator's share takes losses first.", "REQUIRED: a donation to the buffer raises the share price (1 bp rule).", "Terms line three: withdrawals wait for the exit delay <b>not html</b>."];
const books = (o: Partial<{ ss: bigint; sv: bigint; claim: bigint }> = {}): bt.MintBooks => ({ L: { sv: o.sv ?? 1_000_000n, claim: o.claim ?? o.sv ?? 1_000_000n, jv: 100_000n, jclaim: 100_000n }, seniorShares: o.ss ?? 1_000_000n, decimals: 6 });
function card(b: bt.MintBooks, extra: Partial<BtCard> = {}, blocked = false): BtCard {
  const view = { cfg: { minDeposit: 10_000n, exitWindow: 1000n }, decimals: 6, imReceipt: {}, now: 100n } as never;
  const quote = { disclosure: DISC, books: b, depositsBlocked: blocked, problems: [] } as never;
  return { address: K(), problems: [], view, quote, receipts: [], ...extra };
}
const data = (cards: BtCard[], o: Partial<BufferTrancheData> = {}): BufferTrancheData => ({
  cards, error: null, refresh: async () => {}, busy: null, status: null, actionError: null,
  deposit: ended(), requestExit: ended(), cancelExit: vi.fn(async () => {}), completeExit: vi.fn(async () => {}), ...o,
});
const type = (id: string, v: string) => fireEvent.change(screen.getByTestId(id), { target: { value: v } });

describe("BufferTrancheList", () => {
  it("shows EVERY disclosure line, verbatim and as text, before the deposit button", () => {
    const c = card(books()), a = c.address.toBase58();
    render(<BufferTrancheList data={data([c])} connected />);
    const ul = screen.getByTestId(`bt-disclosure-${a}`);
    const lis = within(ul).getAllByRole("listitem");
    expect(lis.map((l) => l.textContent)).toEqual(DISC);
    expect(ul.innerHTML).not.toContain("<b>");
    const btn = screen.getByTestId(`bt-deposit-${a}`);
    expect(ul.compareDocumentPosition(btn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it("quotes the typed amount with the client's own lines and enables Deposit with that amount in atoms", () => {
    const d = data([card(books())]), a = d.cards![0].address.toBase58();
    render(<BufferTrancheList data={d} connected />);
    expect(screen.getByTestId(`bt-deposit-${a}`)).toBeDisabled();
    type(`bt-deposit-amount-${a}`, "100.5");
    const lines = within(screen.getByTestId(`bt-quote-${a}`)).getAllByRole("listitem").map((l) => l.textContent);
    expect(lines).toEqual(bt.mintLines(bt.mintQuote(books(), 100_500_000n), 100_500_000n));
    expect(screen.getByTestId(`bt-worth-${a}`)).toHaveTextContent("You get a stake worth about 100.500000 USDC."); // in the open; the share lines are folded
    expect(screen.getByTestId(`bt-worth-${a}`).closest("details details")).toBeNull();
    fireEvent.click(screen.getByTestId(`bt-deposit-${a}`));
    expect(d.deposit).toHaveBeenCalledWith(d.cards![0], 100_500_000n, expect.any(Function));
  });
  it("below the tranche's minimum deposit the button stays off and the minimum is said", () => {
    const c = card(books()), a = c.address.toBase58();
    render(<BufferTrancheList data={data([c])} connected />);
    type(`bt-deposit-amount-${a}`, "0.005");
    expect(screen.getByTestId(`bt-small-${a}`)).toHaveTextContent("0.010000 USDC");
    expect(screen.getByTestId(`bt-deposit-${a}`)).toBeDisabled();
  });
  it("not connected: no action", () => {
    const c = card(books()), a = c.address.toBase58();
    render(<BufferTrancheList data={data([c])} connected={false} />);
    type(`bt-deposit-amount-${a}`, "100");
    expect(screen.getByTestId(`bt-deposit-${a}`)).toBeDisabled();
  });
  it("a tranche that fails verification is 'Not verified': no deposit, no terms to agree to", () => {
    const c: BtCard = { address: K(), problems: ["its cfg version is 6, this app only supports 7"], view: null, quote: null, receipts: [] }, a = c.address.toBase58();
    render(<BufferTrancheList data={data([c])} connected />);
    fireEvent.click(screen.getByTestId("bt-others-toggle")); // other deployments sit behind one toggle
    expect(screen.getByTestId(`bt-unverified-${a}`)).toHaveTextContent("Not verified");
    expect(screen.queryByTestId(`bt-deposit-${a}`)).toBeNull();
  });
  it("the first deposit is the creator's: a staker's button stays off with the reason", () => {
    const c = card(books(), { view: { cfg: { minDeposit: 1n, exitWindow: 1n }, decimals: 6, imReceipt: null, now: 1n } as never }), a = c.address.toBase58();
    render(<BufferTrancheList data={data([c])} connected />);
    type(`bt-deposit-amount-${a}`, "100");
    expect(screen.getByTestId(`bt-first-${a}`)).toBeInTheDocument();
    expect(screen.getByTestId(`bt-deposit-${a}`)).toBeDisabled();
  });
  it("each buffer is named after the market it protects, in that order; one whose market is not in the list keeps its address and comes last", () => {
    const [btc, sol, other] = [K(), K(), K()];
    const of = (market: PublicKey) => card(books(), { view: { cfg: { minDeposit: 1n, exitWindow: 1n, market }, decimals: 6, imReceipt: K(), now: 1n } as never });
    const cards = [of(other), of(sol), of(btc)];
    render(<BufferTrancheList data={data(cards)} connected nameOf={(k) => (k.equals(btc) ? "BTC-PERP" : k.equals(sol) ? "SOL-PERP" : null)} />);
    const heads = screen.getAllByTestId(/^bt-name-/).map((h) => h.textContent);
    const short = (c: BtCard) => { const a = c.address.toBase58(); return `${a.slice(0, 4)}…${a.slice(-4)}`; };
    expect(heads).toEqual([`BTC-PERP buffer ${short(cards[2])}`, `SOL-PERP buffer ${short(cards[1])}`, `Buffer ${short(cards[0])}`]);
  });
  it("an empty program and a loading/failed read say so", () => {
    const { rerender } = render(<BufferTrancheList data={data([])} connected />);
    expect(screen.getByTestId("bt-empty")).toBeInTheDocument();
    rerender(<BufferTrancheList data={{ ...data([]), cards: undefined }} connected />);
    expect(screen.getByTestId("bt-loading")).toBeInTheDocument();
    rerender(<BufferTrancheList data={{ ...data([]), cards: undefined, error: "rpc down" }} connected />);
    expect(screen.getByTestId("bt-unavailable")).toHaveTextContent("rpc down");
  });
});

describe("a buffer that is not one of ours", () => {
  it("takes no deposit and sits behind the toggle; somebody who is in it sees it and can withdraw", () => {
    const mine = { address: K(), receipt: { cfg: K(), owner: K(), shares: 500_000n, pending: 0n, unlock: 0n, capVal: 0n } };
    const own = card(books()), foreign = card(books(), { closed: true }), held = card(books(), { closed: true, receipts: [mine] }), d = data([own, foreign, held]);
    const id = (c: BtCard) => c.address.toBase58();
    render(<BufferTrancheList data={d} connected />);
    expect(screen.queryByTestId(`bt-${id(foreign)}`)).toBeNull();
    type(`bt-deposit-amount-${id(held)}`, "20");
    expect(screen.getByTestId(`bt-deposit-${id(held)}`)).toBeDisabled();
    expect(screen.getByTestId(`bt-refusal-${id(held)}`)).toHaveTextContent(CLOSED_TEXT);
    fireEvent.click(screen.getByTestId(`bt-exit-max-${id(held)}`));
    fireEvent.click(screen.getByTestId(`bt-exit-${mine.address.toBase58()}`));
    expect(d.requestExit).toHaveBeenCalledWith(held, mine, 500_000n, expect.any(Function));
    fireEvent.click(screen.getByTestId("bt-others-toggle"));
    type(`bt-deposit-amount-${id(foreign)}`, "20");
    expect(screen.getByTestId(`bt-deposit-${id(foreign)}`)).toBeDisabled();
    type(`bt-deposit-amount-${id(own)}`, "20");
    expect(screen.getByTestId(`bt-deposit-${id(own)}`)).toBeEnabled();
  });
});

describe("each way the quote refuses is named and blocks the button", () => {
  // books that make the client's mintQuote return each refusal (checked below against the client, not assumed)
  const cases: { refusal: bt.MintRefusal; b: bt.MintBooks; amount: string; text: RegExp }[] = [
    { refusal: "zero-shares", b: books({ ss: 1_001n, sv: 1_000_000_000n }), amount: "0.000001", text: /too small: it would get no shares/ },
    { refusal: "wiped-out", b: books({ ss: 5_000n, sv: 0n, claim: 0n }), amount: "5", text: /wiped out/ },
    { refusal: "deficit-open", b: books({ ss: 5_000n, sv: 1_000n, claim: 2_000n }), amount: "5", text: /owed a shortfall/ },
    { refusal: "price-guard", b: books({ ss: 5_000n, sv: 7n, claim: 7n }), amount: "0.000001", text: /noticeably less than what you pay in/ },
    { refusal: "below-dead-shares", b: books({ ss: 1_000n, sv: 0n, claim: 0n }), amount: "0.0005", text: /too small to open the buffer/ },
  ];
  for (const c of cases) {
    it(c.refusal, () => {
      const atoms = BigInt(Math.round(Number(c.amount) * 1e6));
      expect(bt.mintQuote(c.b, atoms).refusal).toBe(c.refusal);
      const card1 = card(c.b, { view: { cfg: { minDeposit: 1n, exitWindow: 1n }, decimals: 6, imReceipt: {}, now: 1n } as never }), a = card1.address.toBase58();
      render(<BufferTrancheList data={data([card1])} connected />);
      type(`bt-deposit-amount-${a}`, c.amount);
      expect(screen.getByTestId(`bt-refusal-${a}`)).toHaveTextContent(c.text);
      expect(screen.getByTestId(`bt-deposit-${a}`)).toBeDisabled();
    });
  }
  it("deposits paused by an announced release", () => {
    expect(refusalText(null, true)).toMatch(/Deposits are paused/);
    const c = card(books(), {}, true), a = c.address.toBase58();
    render(<BufferTrancheList data={data([c])} connected />);
    type(`bt-deposit-amount-${a}`, "100");
    expect(screen.getByTestId(`bt-refusal-${a}`)).toHaveTextContent("Deposits are paused");
    expect(screen.getByTestId(`bt-deposit-${a}`)).toBeDisabled();
  });
  it("refusalText covers every MintRefusal of the client", () => {
    for (const r of ["zero-shares", "wiped-out", "deficit-open", "price-guard", "below-dead-shares", "junior-cushion"] as const) expect(refusalText(r)).toBeTruthy();
    expect(refusalText(null)).toBeNull();
  });
});

describe("receipts and withdrawals", () => {
  const rc = (o: Partial<{ shares: bigint; pending: bigint; unlock: bigint }>) => ({ address: K(), receipt: { cfg: K(), owner: K(), shares: o.shares ?? 500_000n, pending: o.pending ?? 0n, unlock: o.unlock ?? 0n, capVal: 0n } });
  it("takes USDC, sends the shares it stands for; each stake shows only the buttons its state allows", () => {
    const idle = rc({}), waitingSoon = rc({ pending: 100n, unlock: 500n }), ready = rc({ pending: 100n, unlock: 50n });
    const c = card(books({ sv: 2_000_000n }), { receipts: [idle, waitingSoon, ready] }), a = c.address.toBase58(), d = data([c]); // one share is worth 2
    render(<BufferTrancheList data={d} connected />);
    const k = (r: typeof idle) => r.address.toBase58();
    expect(screen.getByTestId(`bt-receipt-${k(idle)}`)).toHaveTextContent("Your stake: about 1.000000 USDC");
    expect(screen.getByTestId(`bt-exit-${k(idle)}`)).toBeDisabled();
    type(`bt-exit-amount-${a}`, "0.4");
    fireEvent.click(screen.getByTestId(`bt-exit-${k(idle)}`));
    expect(d.requestExit).toHaveBeenLastCalledWith(c, idle, 200_000n, expect.any(Function));
    type(`bt-exit-amount-${a}`, "1.000001"); // more than the stake is worth
    expect(screen.getByTestId(`bt-exit-${k(idle)}`)).toBeDisabled();
    fireEvent.click(screen.getByTestId(`bt-exit-max-${a}`));
    expect(screen.getByTestId(`bt-exit-amount-${a}`)).toHaveValue("1.000000"); // only the stake that is free to go
    fireEvent.click(screen.getByTestId(`bt-exit-${k(idle)}`));
    expect(d.requestExit).toHaveBeenLastCalledWith(c, idle, 500_000n, expect.any(Function));
    for (const gone of [`bt-cancel-${k(idle)}`, `bt-complete-${k(idle)}`, `bt-exit-${k(waitingSoon)}`, `bt-complete-${k(waitingSoon)}`, `bt-exit-${k(ready)}`]) expect(screen.queryByTestId(gone)).toBeNull();
    expect(screen.getByTestId(`bt-cancel-${k(waitingSoon)}`)).toBeEnabled();
    expect(screen.getByTestId(`bt-receipt-${k(ready)}`)).toHaveAttribute("data-state", "ready");
    fireEvent.click(screen.getByTestId(`bt-complete-${k(ready)}`));
    expect(d.completeExit).toHaveBeenCalledWith(c, ready);
  });
  it("says why a withdrawal is off: more than the stake holds, and that several stakes go one by one", () => {
    const one = card(books(), { receipts: [rc({})] }), a = one.address.toBase58();
    const v = render(<BufferTrancheList data={data([one])} connected />);
    expect(screen.queryByTestId(`bt-exit-note-${a}`)).toBeNull();
    type(`bt-exit-amount-${a}`, "0.6");
    expect(screen.getByTestId(`bt-exit-note-${a}`)).toHaveTextContent("Your stake holds about 0.500000 USDC.");
    v.unmount();
    const two = card(books(), { receipts: [rc({}), rc({ shares: 200_000n })] }), b = two.address.toBase58();
    render(<BufferTrancheList data={data([two])} connected />);
    expect(screen.getByTestId(`bt-exit-note-${b}`)).toHaveTextContent("Each is withdrawn on its own");
    type(`bt-exit-amount-${b}`, "0.6");
    expect(screen.getByTestId(`bt-exit-note-${b}`)).toHaveTextContent("Your largest stake here holds about 0.500000 USDC. Withdraw them one by one.");
  });
  it("Max keeps meaning everything when the stake's worth moves between two reads", () => {
    const mine = rc({}), c = card(books(), { receipts: [mine] }), a = c.address.toBase58(), d = data([c]);
    const { rerender } = render(<BufferTrancheList data={d} connected />);
    fireEvent.click(screen.getByTestId(`bt-exit-max-${a}`));
    const later = { ...c, quote: { ...c.quote!, books: books({ sv: 1_100_000n }) } }, d2 = data([later]);
    rerender(<BufferTrancheList data={d2} connected />);
    fireEvent.click(screen.getByTestId(`bt-exit-${mine.address.toBase58()}`));
    expect(d2.requestExit).toHaveBeenCalledWith(later, mine, 500_000n, expect.any(Function));
  });
  it("a typed amount never takes out more than asked, and never more shares than are held", () => {
    const b = books({ ss: 3_000_001n, sv: 7_777_777n });
    for (const held of [1n, 999n, 1_234_567n, 3_000_001n]) {
      const value = bt.seniorRedeem(held, b.seniorShares, b.L.sv);
      for (const want of [1n, 2n, value / 3n, value - 1n, value]) {
        if (want <= 0n || want > value) continue;
        const n = sharesFor(bt.fmtUnits(want, 6), held, b, 6);
        if (n === null) continue; // worth less than one share
        expect(n <= held).toBe(true);
        expect(bt.seniorRedeem(n, b.seniorShares, b.L.sv) <= want).toBe(true);
      }
      expect(sharesFor(bt.fmtUnits(value, 6), held, b, 6)).toBe(held); // the whole value = every share
      expect(sharesFor(bt.fmtUnits(value + 1n, 6), held, b, 6)).toBeNull();
      expect(sharesFor("max", held, b, 6)).toBe(held);
    }
    for (const bad of ["", "0", "-1", "abc", "1,5"]) expect(sharesFor(bad, 1_000n, b, 6)).toBeNull();
    expect(sharesFor("max", 0n, b, 6)).toBeNull();
    expect(sharesFor("max", 5n, books({ sv: 0n }), 6)).toBe(5n); // a wiped-out stake can still be closed
  });
  it("a stake that was taken out completely is not listed any more", () => {
    const c = card(books(), { receipts: [rc({ shares: 0n })] }), a = c.address.toBase58();
    render(<BufferTrancheList data={data([c])} connected />);
    expect(screen.queryByTestId(`bt-receipts-${a}`)).toBeNull();
    expect(screen.queryByTestId(`bt-exit-amount-${a}`)).toBeNull();
  });
  it("past the end of the exit window a withdrawal cannot be completed (cancel and ask again)", () => {
    const late = rc({ pending: 100n, unlock: 10n });
    const c = card(books(), { receipts: [late], view: { cfg: { minDeposit: 1n, exitWindow: 5n }, decimals: 6, imReceipt: {}, now: 1_000n } as never });
    render(<BufferTrancheList data={data([c])} connected />);
    expect(screen.queryByTestId(`bt-complete-${late.address.toBase58()}`)).toBeNull();
    expect(screen.getByTestId(`bt-cancel-${late.address.toBase58()}`)).toBeEnabled();
    expect(screen.getByTestId(`bt-receipt-${late.address.toBase58()}`).textContent).toMatch(/its time to finish has passed\. Cancel it and request again/);
    expect(screen.getByTestId(`bt-receipt-${late.address.toBase58()}`).textContent).not.toMatch(/ready in about/);
  });
  it("the wait and the window of a withdrawal are said in the open, before the deposit button", () => {
    const c = card(books(), { view: { cfg: { minDeposit: 1n, exitDelay: 600n, exitWindow: 150n }, decimals: 6, imReceipt: {}, now: 100n } as never }), a = c.address.toBase58();
    render(<BufferTrancheList data={data([c])} connected />);
    const line = screen.getByTestId(`bt-wait-${a}`);
    expect(line.textContent).toMatch(/wait about 4 min, then finish within 60 s\. Losses still count while you wait/);
    expect([...document.querySelectorAll("details")].filter((d) => d.contains(line) && d.contains(screen.getByTestId(`bt-disclosure-${a}`)) === false)).toEqual([]);
    expect(line.compareDocumentPosition(screen.getByTestId(`bt-deposit-${a}`)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it("a typed amount survives a failed re-read of its buffer (the card leaves the list as unread and comes back)", () => {
    const c = card(books()), a = c.address.toBase58();
    const unread: BtCard = { address: c.address, problems: ["could not be read: 429"], view: null, quote: null, receipts: [] };
    const { rerender } = render(<BufferTrancheList data={data([c])} connected />);
    type(`bt-deposit-amount-${a}`, "20");
    expect(screen.getByTestId(`bt-deposit-${a}`)).toBeEnabled();
    rerender(<BufferTrancheList data={data([unread])} connected />); // busy RPC: the poll could not read it
    expect(screen.queryByTestId(`bt-deposit-${a}`)).toBeNull();
    rerender(<BufferTrancheList data={data([c])} connected />); // the next poll reads it again
    expect(screen.getByTestId(`bt-deposit-amount-${a}`)).toHaveValue("20");
    expect(screen.getByTestId(`bt-deposit-${a}`)).toBeEnabled();
  });
  it("the typed withdrawal amount also survives, and one buffer's draft never shows in another", () => {
    const rcpt = { address: K(), receipt: { cfg: K(), owner: K(), shares: 500n, pending: 0n, unlock: 0n, capVal: 0n } };
    const c1 = card(books(), { receipts: [rcpt] }), c2 = card(books());
    const a1 = c1.address.toBase58(), a2 = c2.address.toBase58();
    const unread1: BtCard = { address: c1.address, problems: ["could not be read: 429"], view: null, quote: null, receipts: [] };
    const { rerender } = render(<BufferTrancheList data={data([c1, c2])} connected />);
    type(`bt-exit-amount-${a1}`, "123");
    type(`bt-deposit-amount-${a1}`, "7");
    rerender(<BufferTrancheList data={data([unread1, c2])} connected />);
    rerender(<BufferTrancheList data={data([c1, c2])} connected />);
    expect(screen.getByTestId(`bt-exit-amount-${a1}`)).toHaveValue("123");
    expect(screen.getByTestId(`bt-deposit-amount-${a1}`)).toHaveValue("7");
    expect(screen.getByTestId(`bt-deposit-amount-${a2}`)).toHaveValue("");
  });
});
