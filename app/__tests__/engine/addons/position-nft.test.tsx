// @vitest-environment happy-dom
/**
 * Position NFT panel + flows on the SDK's custody layer: what the wallet holds, mint (2 prompts), add funds, withdraw, redeem, selling (the seller signs an
 * offer), buying (the buyer's app checks the offer on its own read BEFORE the wallet is asked), custody errors named by program (980/981), the panel's states.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { decodeSaleOffer, LeanClient } from "@percolator/lean";
import { ComputeBudgetProgram } from "@solana/web3.js";

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }), useConnectionCompat: () => ({ connection: null }) }));

import type { AddonFlowDeps, AddonsContext } from "@/lib/engine/addons/context";
import { readHeldPositions } from "@/lib/engine/addons/custody/reads";
import { mintPositionFlow, depositToPositionFlow, withdrawFromPositionFlow, redeemPositionFlow, createSaleOfferFlow, acceptOfferFlow, inspectOffer } from "@/lib/engine/addons/custody/flows";
import { PositionNftList } from "@/components/lean/addons/PositionNftPanel";
import { ata, k, nftWorld, tokenAcct, type Nft } from "./m5c-chain";

type Plan = { label: string; instructions: TransactionInstruction[]; signers: Keypair[] };
const coreWithdrawFor = (w: Nft) => async (a: { portfolio: PublicKey; owner: PublicKey; destToken: PublicKey; amount: bigint }) => {
  const d = Buffer.alloc(9); d[0] = 7; d.writeBigUInt64LE(a.amount, 1);
  const keys = [w.dex, a.portfolio, a.owner, a.destToken, w.quote, k(), TOKEN_PROGRAM_ID].map((pubkey, i) => ({ pubkey, isSigner: i === 2, isWritable: true }));
  return [new TransactionInstruction({ programId: w.core, data: Buffer.from([10]), keys: [] }), new TransactionInstruction({ programId: w.core, data: d, keys })];
};
const mkCtx = (w: Nft, sentRaw: Buffer[] = []) => ({
  conn: Object.assign(w.chain, { sendRawTransaction: async (raw: Buffer) => { sentRaw.push(Buffer.from(raw)); return "BUYSIG"; }, confirmTransaction: async () => ({ value: { err: null } }) }),
  dep: { custody: { program: w.program } },
  lean: {
    deployment: { programs: { percolator: w.core }, dex: w.dex, quoteMint: w.quote }, isTransientError: () => false, explainError: () => "base-explained", info: async () => ({ quoteDecimals: 6 }),
    quoteTokenAccount: async (o: PublicKey) => ata(w.quote, o),
    planDeposit: async (a: { account: PublicKey; amount: bigint }) => ({ label: "deposit", signers: [], instructions: [new TransactionInstruction({ programId: w.core, data: Buffer.from([6]), keys: [{ pubkey: a.account, isSigner: false, isWritable: true }] })] }),
    planRealizeFlat: async () => null,
    client: { withdraw: coreWithdrawFor(w) },
  },
}) as unknown as AddonsContext;
const wallet = (kp: Keypair) => ({ publicKey: kp.publicKey, signTransaction: vi.fn(async (tx: Transaction) => { tx.partialSign(kp); return tx; }) });
const deps = (ctx: AddonsContext, kp: Keypair, sent: Plan[], over: Partial<AddonFlowDeps> = {}) =>
  ({ ctx, wallet: wallet(kp), sender: async ({ plan }: { plan: Plan }) => { sent.push(plan); return "SIG"; }, sleep: async () => {}, ...over }) as unknown as AddonFlowDeps;
const held = async (w: Nft) => (await readHeldPositions(mkCtx(w), w.holder.publicKey))[0];
afterEach(() => cleanup());

describe("reads", () => {
  it("the NFT a wallet holds, with funds, margin and open trades from the account behind it; a wallet without one sees nothing", async () => {
    const w = nftWorld({ legs: true }), ctx = mkCtx(w);
    const [h] = await readHeldPositions(ctx, w.holder.publicKey);
    expect([h.pos.rec.equals(w.rec), h.capital, h.lockedMargin, h.openTrades, h.markets[0].equals(w.market)]).toEqual([true, 400_000_000n, 50_000_000n, 1, true]);
    expect(await readHeldPositions(ctx, k())).toEqual([]);
  });
});

describe("flows", () => {
  it("mint = 2 prompts: prepare the accounts, then Open + the first deposit in the same transaction; no deposit = Open alone", async () => {
    const w = nftWorld(), sent: Plan[] = [], d = deps(mkCtx(w), w.holder, sent);
    const r = await mintPositionFlow(d, { deposit: 7_000_000n });
    expect(sent.map((p) => p.label)).toEqual(["prepare position NFT", "mint position NFT"]);
    expect(sent[0].signers).toHaveLength(3); // prepare: rec, nftMint, token (SDK 7c540a5: the portfolio key signs transaction 2)
    expect(sent[1].signers).toHaveLength(2); // open: rec + portfolio
    expect(sent[1].instructions.map((i) => [i.programId.equals(w.program), i.data[0]])).toEqual([[false, 0], [true, 0], [false, 6]]); // create portfolio (system), custody Open, Core deposit
    expect(r.signatures).toEqual(["SIG", "SIG"]);
    const s2: Plan[] = []; await mintPositionFlow(deps(mkCtx(w), w.holder, s2), {});
    expect(s2[1].instructions).toHaveLength(2);
  });
  it("SDK 7c540a5 two-transaction mint: tx 1 is signed by rec/mint/token only, tx 2 (Open + the REAL Core deposit) by rec AND portfolio, and fits 1232 bytes", async () => {
    const w = nftWorld(), sent: Plan[] = [], ctx = mkCtx(w);
    const real = new LeanClient({} as never, { programs: { percolator: w.core }, dex: w.dex } as never);
    (real as unknown as { vaultAccounts: () => Promise<unknown> }).vaultAccounts = async () => ({ dex: w.dex, mint: w.quote, vault: k(), tokenProgram: TOKEN_PROGRAM_ID });
    (ctx.lean as unknown as { planDeposit: unknown }).planDeposit = async (a: { account: PublicKey; sourceToken: PublicKey; amount: bigint }) =>
      ({ label: "deposit", signers: [], instructions: await real.deposit({ portfolio: a.account, depositor: w.holder.publicKey, sourceToken: a.sourceToken, amount: a.amount }) });
    const r = await mintPositionFlow(deps(ctx, w.holder, sent), { deposit: 7_000_000n });
    const [tx1, tx2] = sent;
    const keyOf = (kp: Keypair) => kp.publicKey.toBase58();
    expect(tx1.signers.map(keyOf)).not.toContain(r.portfolio.toBase58());
    expect(tx1.signers.map(keyOf)).toContain(r.rec.toBase58());
    expect(tx2.signers.map(keyOf).sort()).toEqual([r.rec.toBase58(), r.portfolio.toBase58()].sort());
    // the transaction the sender builds: priority/compute budget instructions + the plan, signed by the wallet and the plan's signers
    const build = (p: Plan) => {
      const tx = new Transaction({ feePayer: w.holder.publicKey, recentBlockhash: "11111111111111111111111111111111" });
      tx.add(ComputeBudgetProgram.requestHeapFrame({ bytes: 131072 }), ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1000 }), ...p.instructions);
      tx.partialSign(w.holder, ...p.signers);
      return tx;
    };
    const t2 = build(tx2), t1 = build(tx1);
    expect(t2.serialize().length).toBeLessThanOrEqual(1232);
    expect(t1.serialize().length).toBeLessThanOrEqual(1232);
    expect(t2.signatures.map((x) => x.publicKey.toBase58()).sort()).toEqual([w.holder.publicKey.toBase58(), r.rec.toBase58(), r.portfolio.toBase58()].sort());
    expect(t2.verifySignatures()).toBe(true);
    expect(tx2.instructions.map((i) => i.programId.equals(w.core))).toContain(true); // the Core deposit is in transaction 2
  });
  it("add funds = 1 plan; withdraw all = custody Op 1 for the holder with the Core withdraw's accounts; nothing to withdraw sends nothing", async () => {
    const w = nftWorld(), sent: Plan[] = [], d = deps(mkCtx(w), w.holder, sent), pos = (await held(w)).pos;
    await depositToPositionFlow(d, pos, 1_000_000n);
    expect(sent[0].instructions[0].data[0]).toBe(6);
    await withdrawFromPositionFlow(d, pos);
    const ix = sent[1].instructions;
    expect([ix[0].programId.equals(w.core), ix[1].programId.equals(w.program), ix[1].data[0], ix[1].data.readBigUInt64LE(1)]).toEqual([true, true, 1, 400_000_000n]);
    expect(ix[1].keys.find((x) => x.pubkey.equals(w.holder.publicKey))!.isSigner).toBe(true);
    const e = nftWorld({ capital: 0n }), s2: Plan[] = [];
    await expect(withdrawFromPositionFlow(deps(mkCtx(e), e.holder, s2), (await held(e)).pos)).rejects.toThrow(/nothing to withdraw/);
    expect(s2).toHaveLength(0);
    await expect(depositToPositionFlow(d, pos, 0n)).rejects.toThrow(/more than 0/);
  });
  it("redeem = withdraw everything + Op 5 in ONE transaction; a position with open trades is refused first", async () => {
    const w = nftWorld(), sent: Plan[] = [];
    await redeemPositionFlow(deps(mkCtx(w), w.holder, sent), (await held(w)).pos);
    expect(sent).toHaveLength(1);
    expect(sent[0].instructions.filter((i) => i.programId.equals(w.program)).map((i) => i.data[0])).toEqual([1, 5]);
    const t = nftWorld({ legs: true }), s2: Plan[] = [];
    await expect(redeemPositionFlow(deps(mkCtx(t), t.holder, s2), (await held(t)).pos)).rejects.toThrow(/open trades/);
    expect(s2).toHaveLength(0);
    const empty = nftWorld({ capital: 0n }), s3: Plan[] = [];
    await redeemPositionFlow(deps(mkCtx(empty), empty.holder, s3), (await held(empty)).pos);
    expect(s3[0].instructions.map((i) => i.data[0])).toEqual([5]);
  });
});

describe("sale: seller builds and signs, buyer checks and signs", () => {
  const setup = () => {
    const w = nftWorld(), buyer = Keypair.generate();
    w.chain.put(ata(w.quote, buyer.publicKey), TOKEN_PROGRAM_ID, tokenAcct(w.quote, buyer.publicKey, 1_000_000_000n));
    return { w, buyer };
  };
  it("the seller signs ONCE and the offer decodes to [compute, buyer's NFT account, payment, Op 7 last]; a gift has no payment; yourself / negative price refused with no prompt", async () => {
    const { w, buyer } = setup(), sent: Plan[] = [], d = deps(mkCtx(w), w.holder, sent), pos = (await held(w)).pos;
    const o = await createSaleOfferFlow(d, pos, { to: buyer.publicKey, price: 400_000_000n });
    expect((d.wallet.signTransaction as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1);
    const tx = decodeSaleOffer(o.offer).tx;
    expect(tx.instructions.at(-1)!.programId.equals(w.program)).toBe(true);
    expect(tx.instructions).toHaveLength(4);
    expect([o.gift, o.price, o.value]).toEqual([false, 400_000_000n, 400_000_000n]);
    const g = await createSaleOfferFlow(d, pos, { to: buyer.publicKey, price: 0n });
    expect([g.gift, decodeSaleOffer(g.offer).tx.instructions]).toEqual([true, expect.arrayContaining([])]);
    expect(decodeSaleOffer(g.offer).tx.instructions).toHaveLength(3);
    const prompts = (d.wallet.signTransaction as ReturnType<typeof vi.fn>).mock.calls.length;
    await expect(createSaleOfferFlow(d, pos, { to: w.holder.publicKey, price: 1n })).rejects.toThrow(/another wallet|differ from you/);
    await expect(createSaleOfferFlow(d, pos, { to: buyer.publicKey, price: -1n })).rejects.toThrow(/negative/);
    expect((d.wallet.signTransaction as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(prompts);
  });
  it("with open trades the seller first refreshes them (one extra prompt), then signs the offer", async () => {
    const w = nftWorld({ legs: true }), buyer = Keypair.generate(), sent: Plan[] = [];
    w.chain.put(ata(w.quote, buyer.publicKey), TOKEN_PROGRAM_ID, tokenAcct(w.quote, buyer.publicKey, 1_000_000_000n));
    const o = await createSaleOfferFlow(deps(mkCtx(w), w.holder, sent), (await held(w)).pos, { to: buyer.publicKey, price: 450_000_000n });
    expect(sent).toHaveLength(1);
    expect([sent[0].label, sent[0].instructions[0].programId.equals(w.core)]).toEqual(["refresh position legs", true]);
    expect(o.price).toBe(450_000_000n);
  });
  it("the buyer: check says ok with the price and value; buy signs ONCE and sends the raw transaction; a bad offer is refused WITHOUT asking the wallet", async () => {
    const { w, buyer } = setup(), pos = (await held(w)).pos, raw: Buffer[] = [];
    const o = await createSaleOfferFlow(deps(mkCtx(w), w.holder, []), pos, { to: buyer.publicKey, price: 400_000_000n });
    const v = await inspectOffer(mkCtx(w), o.offer, buyer.publicKey);
    expect([v.ok, v.price, v.value]).toEqual([true, 400_000_000n, 400_000_000n]);
    const d = deps(mkCtx(w, raw), buyer, []);
    const r = await acceptOfferFlow(d, o.offer);
    expect([r.signature, (d.wallet.signTransaction as ReturnType<typeof vi.fn>).mock.calls.length, raw.length]).toEqual(["BUYSIG", 1, 1]);
    expect(Transaction.from(raw[0]).verifySignatures()).toBe(true);
    // the portfolio changes after the offer was made (a deposit): the snapshot no longer matches -> not signed
    const { w: w2, buyer: b2 } = setup(), p2 = (await held(w2)).pos;
    const o2 = await createSaleOfferFlow(deps(mkCtx(w2), w2.holder, []), p2, { to: b2.publicKey, price: 400_000_000n });
    w2.chain.patch(w2.portfolio, (b) => b.writeBigUInt64LE(400_000_001n, 88));
    const d2 = deps(mkCtx(w2), b2, []);
    await expect(acceptOfferFlow(d2, o2.offer)).rejects.toThrow(/Not signing this offer.*different portfolio state/);
    expect((d2.wallet.signTransaction as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(0);
    await expect(acceptOfferFlow(deps(mkCtx(w2), b2, []), "not an offer")).rejects.toThrow(/Not signing this offer: This is not a position offer/);
  });
  it("a rate limit after the buyer signed sends the same bytes again: one approval, one purchase", async () => {
    const { w, buyer } = setup(), pos = (await held(w)).pos, raw: Buffer[] = [];
    const o = await createSaleOfferFlow(deps(mkCtx(w), w.holder, []), pos, { to: buyer.publicKey, price: 400_000_000n });
    const ctx = mkCtx(w), d = deps(ctx, buyer, []);
    (ctx.conn as unknown as { sendRawTransaction: unknown }).sendRawTransaction = async (b: Buffer) => { raw.push(Buffer.from(b)); if (raw.length < 3) throw new Error("429 Too Many Requests: rate limited"); return "BUYSIG"; };
    vi.useFakeTimers();
    try {
      const done = acceptOfferFlow(d, o.offer);
      await vi.advanceTimersByTimeAsync(4_000);
      expect((await done).signature).toBe("BUYSIG");
    } finally { vi.useRealTimers(); }
    expect([raw.length, new Set(raw.map((b) => b.toString("hex"))).size]).toEqual([3, 1]);
    expect((d.wallet.signTransaction as ReturnType<typeof vi.fn>).mock.calls).toHaveLength(1);
  });
  it("a chain refusal of the sale is named by the failing program: custody 980 = progMismatch, FeedRelay 980 = notUpgradeAuth (same code, different program)", async () => {
    const { w, buyer } = setup(), pos = (await held(w)).pos;
    const o = await createSaleOfferFlow(deps(mkCtx(w), w.holder, []), pos, { to: buyer.publicKey, price: 400_000_000n });
    const relay = k();
    const refuse = (pid: PublicKey) => {
      const ctx = mkCtx(w); (ctx.dep as { feedRelay?: PublicKey }).feedRelay = relay;
      (ctx.conn as unknown as { sendRawTransaction: unknown }).sendRawTransaction = async () => { throw Object.assign(new Error("Simulation failed"), { logs: [`Program ${pid.toBase58()} failed: custom program error: 0x3d4`] }); };
      return deps(ctx, buyer, []);
    };
    await expect(acceptOfferFlow(refuse(w.program), o.offer)).rejects.toMatchObject({ code: 980, message: expect.stringContaining("custody.progMismatch (980)") });
    await expect(acceptOfferFlow(refuse(relay), o.offer)).rejects.toMatchObject({ code: 980, message: expect.stringContaining("relay.notUpgradeAuth (980)") });
  });
});

// ------------------------------------------------------------------------------------------------------------- the panel
const dataOf = async (w: Nft | null, over: Record<string, unknown> = {}) => ({
  held: w ? await readHeldPositions(mkCtx(w), w.holder.publicKey) : [], error: null, refresh: async () => {}, busy: null, status: null, actionError: null, offer: null, inspected: null,
  mint: vi.fn(async () => {}), deposit: vi.fn(async () => {}), withdraw: vi.fn(async () => {}), redeem: vi.fn(async () => {}), makeOffer: vi.fn(async () => {}), check: vi.fn(async () => {}), clearCheck: vi.fn(), buy: vi.fn(async () => {}), ...over,
});
describe("Position NFT panel", () => {
  it("empty wallet: says so; Mint works with and without funds (blank = none) and is off for garbage", async () => {
    const d = await dataOf(null);
    render(<PositionNftList data={d as never} connected />);
    expect(screen.getByTestId("nft-empty")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("nft-mint")); expect(d.mint).toHaveBeenLastCalledWith(undefined);
    fireEvent.change(screen.getByTestId("nft-mint-amount"), { target: { value: "12.5" } }); fireEvent.click(screen.getByTestId("nft-mint")); expect(d.mint).toHaveBeenLastCalledWith(12_500_000n);
    fireEvent.change(screen.getByTestId("nft-mint-amount"), { target: { value: "abc" } }); expect(screen.getByTestId("nft-mint")).toBeDisabled();
  });
  it("a held NFT shows funds / margin / trades; add, withdraw (blank = all), sell and redeem call the hook; redeem is off while trades are open, with the reason", async () => {
    const w = nftWorld({ legs: true }), d = await dataOf(w), rec = w.rec.toBase58(), buyer = Keypair.generate().publicKey;
    render(<PositionNftList data={d as never} connected />);
    expect([screen.getByTestId(`nft-capital-${rec}`).textContent, screen.getByTestId(`nft-margin-${rec}`).textContent, screen.getByTestId(`nft-trades-${rec}`).textContent]).toEqual(["$400", "$50", "1"]);
    expect(screen.getByTestId(`nft-redeem-${rec}`)).toBeDisabled();
    expect(screen.getByTestId(`nft-redeem-reason-${rec}`)).toBeInTheDocument();
    fireEvent.change(screen.getByTestId(`nft-add-amount-${rec}`), { target: { value: "3" } }); fireEvent.click(screen.getByTestId(`nft-add-${rec}`));
    expect(d.deposit).toHaveBeenCalledWith(expect.objectContaining({ rec: w.rec }), 3_000_000n);
    fireEvent.click(screen.getByTestId(`nft-withdraw-${rec}`)); expect(d.withdraw).toHaveBeenLastCalledWith(expect.anything(), undefined);
    fireEvent.change(screen.getByTestId(`nft-withdraw-amount-${rec}`), { target: { value: "1.5" } }); fireEvent.click(screen.getByTestId(`nft-withdraw-${rec}`)); expect(d.withdraw).toHaveBeenLastCalledWith(expect.anything(), 1_500_000n);
    expect(screen.getByTestId(`nft-sell-${rec}`)).toBeDisabled();
    fireEvent.change(screen.getByTestId(`nft-sell-to-${rec}`), { target: { value: "nope" } }); fireEvent.change(screen.getByTestId(`nft-sell-price-${rec}`), { target: { value: "5" } });
    expect(screen.getByTestId(`nft-sell-${rec}`)).toBeDisabled();
    fireEvent.change(screen.getByTestId(`nft-sell-to-${rec}`), { target: { value: buyer.toBase58() } });
    fireEvent.click(screen.getByTestId(`nft-sell-${rec}`));
    expect(d.makeOffer).toHaveBeenCalledWith(expect.objectContaining({ rec: w.rec }), buyer, 5_000_000n);
  });
  it("a flat NFT can be redeemed", async () => {
    const w = nftWorld(), d = await dataOf(w), rec = w.rec.toBase58();
    render(<PositionNftList data={d as never} connected />);
    fireEvent.click(screen.getByTestId(`nft-redeem-${rec}`)); expect(d.redeem).toHaveBeenCalledTimes(1);
  });
  it("buy: Buy stays off until a check says ok; a failed check lists the problems and warns; the offer the seller made is shown as text", async () => {
    const bad = { ok: false, problems: ["the price 5 is higher than the position's value (4)"], warnings: [], seller: null, rec: null, nftMint: null, price: 5n, gift: false, value: 4n, capital: null, locked: null, legCount: null, blocksLeft: 10 };
    const d = await dataOf(null, { inspected: bad });
    const a = render(<PositionNftList data={d as never} connected />);
    expect(screen.getByTestId("nft-buy")).toBeDisabled();
    expect(screen.getByTestId("nft-check-result")).toHaveAttribute("data-state", "problem");
    expect(screen.getByTestId("nft-check-problems")).toHaveTextContent("higher than the position's value");
    fireEvent.change(screen.getByTestId("nft-buy-text"), { target: { value: "xyz" } }); expect(d.clearCheck).toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("nft-check")); expect(d.check).toHaveBeenCalledWith("xyz");
    a.unmount();
    const ok = { ...bad, ok: true, problems: [], price: 400_000_000n, value: 400_000_000n, capital: 400_000_000n, legCount: 0, warnings: ["this offer is about to expire"] };
    const d2 = await dataOf(null, { inspected: ok, offer: { offer: "OFFERTEXT", price: 5_000_000n, gift: false, value: 6_000_000n, buyer: Keypair.generate().publicKey, lastValidBlockHeight: 1 } });
    render(<PositionNftList data={d2 as never} connected />);
    expect(screen.getByTestId("nft-check-price")).toHaveTextContent("$400");
    expect(screen.getByTestId("nft-check-warnings")).toHaveTextContent("about to expire");
    expect(screen.getByTestId("nft-offer-text")).toHaveValue("OFFERTEXT");
    fireEvent.change(screen.getByTestId("nft-buy-text"), { target: { value: "xyz" } });
    expect(screen.getByTestId("nft-buy")).toBeEnabled();
    fireEvent.click(screen.getByTestId("nft-buy")); expect(d2.buy).toHaveBeenCalledWith("xyz");
  });
  it("disconnected: nothing can be pressed", async () => {
    render(<PositionNftList data={(await dataOf(null)) as never} connected={false} />);
    expect(screen.getByTestId("nft-mint")).toBeDisabled(); expect(screen.getByTestId("nft-check")).toBeDisabled(); expect(screen.getByTestId("nft-buy")).toBeDisabled();
  });
});
