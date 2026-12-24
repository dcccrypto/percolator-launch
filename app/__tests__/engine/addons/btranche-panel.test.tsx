// @vitest-environment happy-dom
/**
 * Buffer deposits panel: the program's own terms (every line of the client's disclosure) are on screen BEFORE the deposit button, the typed amount
 * is quoted by the client's mintLines, and each way the quote refuses is named in plain words with the button disabled.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, within } from "@testing-library/react";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { bt, refusalText, type BtCard } from "@/lib/engine/addons/btranche/tranche";
import type { BufferTrancheData } from "@/hooks/lean/addons/useBufferTranches";
import { BufferTrancheList } from "@/components/lean/addons/BufferTranchePanel";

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
  deposit: vi.fn(async () => {}), requestExit: vi.fn(async () => {}), cancelExit: vi.fn(async () => {}), completeExit: vi.fn(async () => {}), ...o,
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
    fireEvent.click(screen.getByTestId(`bt-deposit-${a}`));
    expect(d.deposit).toHaveBeenCalledWith(d.cards![0], 100_500_000n);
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
  it("request: needs shares within the holding; cancel/complete only with a withdrawal waiting; complete only inside its window", () => {
    const idle = rc({}), waitingSoon = rc({ pending: 100n, unlock: 500n }), ready = rc({ pending: 100n, unlock: 50n });
    const c = card(books(), { receipts: [idle, waitingSoon, ready] }), a = c.address.toBase58(), d = data([c]);
    render(<BufferTrancheList data={d} connected />);
    const k = (r: typeof idle) => r.address.toBase58();
    expect(screen.getByTestId(`bt-exit-${k(idle)}`)).toBeDisabled();
    type(`bt-exit-shares-${a}`, "200000");
    expect(screen.getByTestId(`bt-exit-${k(idle)}`)).toBeEnabled();
    fireEvent.click(screen.getByTestId(`bt-exit-${k(idle)}`));
    expect(d.requestExit).toHaveBeenCalledWith(c, idle, 200_000n);
    type(`bt-exit-shares-${a}`, "999999999");
    expect(screen.getByTestId(`bt-exit-${k(idle)}`)).toBeDisabled();
    expect(screen.getByTestId(`bt-cancel-${k(idle)}`)).toBeDisabled();
    expect(screen.getByTestId(`bt-complete-${k(idle)}`)).toBeDisabled();
    expect(screen.getByTestId(`bt-exit-${k(waitingSoon)}`)).toBeDisabled();
    expect(screen.getByTestId(`bt-cancel-${k(waitingSoon)}`)).toBeEnabled();
    expect(screen.getByTestId(`bt-complete-${k(waitingSoon)}`)).toBeDisabled();
    expect(screen.getByTestId(`bt-receipt-${k(ready)}`)).toHaveAttribute("data-state", "ready");
    fireEvent.click(screen.getByTestId(`bt-complete-${k(ready)}`));
    expect(d.completeExit).toHaveBeenCalledWith(c, ready);
  });
  it("past the end of the exit window a withdrawal cannot be completed (cancel and ask again)", () => {
    const late = rc({ pending: 100n, unlock: 10n });
    const c = card(books(), { receipts: [late], view: { cfg: { minDeposit: 1n, exitWindow: 5n }, decimals: 6, imReceipt: {}, now: 1_000n } as never });
    render(<BufferTrancheList data={data([c])} connected />);
    expect(screen.getByTestId(`bt-complete-${late.address.toBase58()}`)).toBeDisabled();
    expect(screen.getByTestId(`bt-cancel-${late.address.toBase58()}`)).toBeEnabled();
    expect(screen.getByTestId(`bt-receipt-${late.address.toBase58()}`).textContent).toMatch(/its time to finish has passed: cancel it and request again/);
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
  it("the typed withdrawal shares also survive, and one buffer's draft never shows in another", () => {
    const rcpt = { address: K(), receipt: { cfg: K(), owner: K(), shares: 500n, pending: 0n, unlock: 0n, capVal: 0n } };
    const c1 = card(books(), { receipts: [rcpt] }), c2 = card(books());
    const a1 = c1.address.toBase58(), a2 = c2.address.toBase58();
    const unread1: BtCard = { address: c1.address, problems: ["could not be read: 429"], view: null, quote: null, receipts: [] };
    const { rerender } = render(<BufferTrancheList data={data([c1, c2])} connected />);
    type(`bt-exit-shares-${a1}`, "123");
    type(`bt-deposit-amount-${a1}`, "7");
    rerender(<BufferTrancheList data={data([unread1, c2])} connected />);
    rerender(<BufferTrancheList data={data([c1, c2])} connected />);
    expect(screen.getByTestId(`bt-exit-shares-${a1}`)).toHaveValue("123");
    expect(screen.getByTestId(`bt-deposit-amount-${a1}`)).toHaveValue("7");
    expect(screen.getByTestId(`bt-deposit-amount-${a2}`)).toHaveValue("");
  });
});
