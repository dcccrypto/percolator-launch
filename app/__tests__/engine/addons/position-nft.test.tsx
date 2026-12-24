// @vitest-environment happy-dom
/**
 * Position NFT panel + flows: what the wallet holds, mint (2 prompts), add funds, withdraw, redeem, custody errors named by program (980/981),
 * and the exact accounts and data of each built instruction against rewrite/IFACE-custody-btranche.md. The Core instructions come from the
 * SDK's real LeanClient over an in-memory chain.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, ComputeBudgetProgram } from "@solana/web3.js";
import { ASSOCIATED_TOKEN_PROGRAM_ID, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { companions, LeanClient } from "@percolator/lean";

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: null }), useConnectionCompat: () => ({ connection: null }) }));

import type { AddonFlowDeps, AddonsContext } from "@/lib/engine/addons/context";
import { readHeldPositions } from "@/lib/engine/addons/custody/reads";
import { mintPositionFlow, depositToPositionFlow, withdrawFromPositionFlow, redeemPositionFlow } from "@/lib/engine/addons/custody/flows";
import { wrapCoreWithdraw } from "@/lib/engine/addons/custody/nft";
import { PositionNftList } from "@/components/lean/addons/PositionNftPanel";
import { ata, k, nftWorld, type Nft } from "./m5c-chain";
import { ended } from "../ended";

type Plan = { label: string; instructions: TransactionInstruction[]; signers: Keypair[] };
const vaults = new WeakMap<Nft, PublicKey>();
const vaultOf = (w: Nft) => vaults.get(w) ?? vaults.set(w, k()).get(w)!;
const clientOf = (w: Nft) => {
  const client = new LeanClient(w.chain as never, { programs: { percolator: w.core }, dex: w.dex, quoteMint: w.quote, markets: {} } as never);
  (client as unknown as { vaultAccounts: () => Promise<unknown> }).vaultAccounts = async () => ({ dex: w.dex, mint: w.quote, vault: vaultOf(w) });
  return client;
};
const mkCtx = (w: Nft) => {
  const client = clientOf(w);
  return {
    conn: w.chain, dep: { custody: { program: w.program } },
    lean: {
      deployment: { programs: { percolator: w.core }, dex: w.dex, quoteMint: w.quote }, isTransientError: () => false, explainError: () => "base-explained", info: async () => ({ quoteDecimals: 6 }),
      quoteTokenAccount: async (o: PublicKey) => ata(w.quote, o),
      planDeposit: async (a: { owner: PublicKey; account: PublicKey; sourceToken: PublicKey; amount: bigint }) =>
        ({ label: "deposit", signers: [], instructions: await client.deposit({ portfolio: a.account, depositor: a.owner, sourceToken: a.sourceToken, amount: a.amount }) }),
      planRealizeFlat: async () => null,
      client,
    },
  } as unknown as AddonsContext;
};
const wallet = (kp: Keypair) => ({ publicKey: kp.publicKey, signTransaction: vi.fn(async (tx: Transaction) => { tx.partialSign(kp); return tx; }) });
const deps = (ctx: AddonsContext, kp: Keypair, sent: Plan[], over: Partial<AddonFlowDeps> = {}) =>
  ({ ctx, wallet: wallet(kp), sender: async ({ plan }: { plan: Plan }) => { sent.push(plan); return "SIG"; }, sleep: async () => {}, ...over }) as unknown as AddonFlowDeps;
const held = async (w: Nft) => (await readHeldPositions(mkCtx(w), w.holder.publicKey))[0];
const u64At = (d: Uint8Array, o: number) => new DataView(d.buffer, d.byteOffset, d.byteLength).getBigUint64(o, true);
/** [pubkey, "ws"] per account, as IFACE writes them */
const metas = (ix: TransactionInstruction) => ix.keys.map((m) => [m.pubkey.toBase58(), `${m.isWritable ? "w" : ""}${m.isSigner ? "s" : ""}`]);
const want = (...rows: [PublicKey, string][]) => rows.map(([p, f]) => [p.toBase58(), f]);
afterEach(() => cleanup());

describe("reads", () => {
  it("the NFT a wallet holds, with funds, margin and open trades from the account behind it; a wallet without one sees nothing", async () => {
    const w = nftWorld({ legs: true }), ctx = mkCtx(w);
    const [h] = await readHeldPositions(ctx, w.holder.publicKey);
    expect([h.pos.rec.equals(w.rec), h.capital, h.lockedMargin, h.openTrades, h.markets[0].equals(w.market)]).toEqual([true, 400_000_000n, 50_000_000n, 1, true]);
    expect(await readHeldPositions(ctx, k())).toEqual([]);
  });
  it("an account that cannot be read is unknown (null), never 0", async () => {
    const w = nftWorld();
    w.chain.put(w.portfolio, w.core, Buffer.alloc(8));
    const h = await held(w);
    expect([h.capital, h.lockedMargin, h.openTrades]).toEqual([null, null, null]);
    render(<PositionNftList data={(await dataOf(w)) as never} connected />);
    const rec = w.rec.toBase58();
    expect(screen.getByTestId(`nft-capital-${rec}`).textContent).toBe("–");
    expect(screen.getByTestId(`nft-redeem-${rec}`)).toBeDisabled();
  });
});

/** the holder's own USDC account is made in the same transaction unless it exists: a holder who received the NFT may never have had one */
const isMakeUsdc = (ix: TransactionInstruction, w: ReturnType<typeof nftWorld>) => ix.programId.equals(ASSOCIATED_TOKEN_PROGRAM_ID) && ix.data[0] === 1 && ix.keys[1].pubkey.equals(ata(w.quote, w.holder.publicKey)) && ix.keys[2].pubkey.equals(w.holder.publicKey);
describe("flows", () => {
  it("mint = 2 prompts: prepare the accounts, then Open + the first deposit in one transaction; Open's accounts and data are IFACE op 0; it fits", async () => {
    const w = nftWorld(), sent: Plan[] = [];
    const r = await mintPositionFlow(deps(mkCtx(w), w.holder, sent), { deposit: 7_000_000n });
    const [tx1, tx2] = sent;
    expect(sent.map((p) => p.label)).toEqual(["prepare position NFT", "mint position NFT"]);
    const [pda, bump] = companions.positionCustody.deriveCustodyPda(w.program, r.rec);
    const [create, open, dep] = tx2.instructions;
    expect(create.programId.equals(SystemProgram.programId)).toBe(true);
    expect([u64At(create.data, 12), new PublicKey(create.data.subarray(20, 52)).equals(w.core)]).toEqual([904n, true]);
    expect(open.programId.equals(w.program)).toBe(true);
    expect([...open.data]).toEqual([0, bump]);
    const tok = tx1.signers[2].publicKey;
    expect(metas(open)).toEqual(want([r.rec, "ws"], [w.holder.publicKey, "s"], [w.core, ""], [pda, ""], [w.dex, ""], [r.portfolio, "ws"], [r.nftMint, "w"], [tok, "w"], [TOKEN_PROGRAM_ID, ""],
      [companions.positionCustody.deriveCfgPda(w.program)[0], ""]));
    expect([dep.programId.equals(w.core), dep.data[0], u64At(dep.data, 1)]).toEqual([true, 6, 7_000_000n]);
    const keyOf = (kp: Keypair) => kp.publicKey.toBase58();
    expect(tx1.signers).toHaveLength(3);
    expect(tx1.signers.map(keyOf)).not.toContain(r.portfolio.toBase58());
    expect(tx2.signers.map(keyOf).sort()).toEqual([r.rec.toBase58(), r.portfolio.toBase58()].sort());
    for (const p of sent) {
      const tx = new Transaction({ feePayer: w.holder.publicKey, recentBlockhash: "11111111111111111111111111111111" });
      tx.add(ComputeBudgetProgram.requestHeapFrame({ bytes: 131072 }), ComputeBudgetProgram.setComputeUnitLimit({ units: 1_000_000 }), ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 1000 }), ...p.instructions);
      tx.partialSign(w.holder, ...p.signers);
      expect(tx.serialize().length).toBeLessThanOrEqual(1232);
    }
    expect(r.signatures).toEqual(["SIG", "SIG"]);
    const s2: Plan[] = []; await mintPositionFlow(deps(mkCtx(w), w.holder, s2), {});
    expect(s2[1].instructions).toHaveLength(2);
  });
  it("add funds = 1 plan; withdraw all = custody Op 1 with IFACE's accounts; nothing to withdraw sends nothing", async () => {
    const w = nftWorld(), sent: Plan[] = [], d = deps(mkCtx(w), w.holder, sent), pos = (await held(w)).pos;
    await depositToPositionFlow(d, pos, 1_000_000n);
    expect(sent[0].instructions[0].data[0]).toBe(6);
    await withdrawFromPositionFlow(d, pos);
    const ix = sent[1].instructions.at(-1)!, dest = ata(w.quote, w.holder.publicKey);
    expect(sent[1].instructions).toHaveLength(2); expect(isMakeUsdc(sent[1].instructions[0], w)).toBe(true); // no places: nothing to refresh
    expect([ix.programId.equals(w.program), ix.data.length, ix.data[0], u64At(ix.data, 1)]).toEqual([true, 9, 1, 400_000_000n]);
    expect(metas(ix)).toEqual(want([w.rec, ""], [w.holder.publicKey, "s"], [w.holderTok, ""], [w.core, ""], [w.pda, ""], [w.dex, ""], [w.portfolio, "w"], [dest, "w"], [w.quote, ""], [vaultOf(w), "w"], [TOKEN_PROGRAM_ID, ""]));
    const e = nftWorld({ capital: 0n }), s2: Plan[] = [];
    await expect(withdrawFromPositionFlow(deps(mkCtx(e), e.holder, s2), (await held(e)).pos)).rejects.toThrow(/nothing to withdraw/);
    await expect(withdrawFromPositionFlow(deps(mkCtx(e), e.holder, s2), (await held(e)).pos, 0n)).rejects.toThrow(/nothing to withdraw/);
    expect(s2).toHaveLength(0);
    await expect(depositToPositionFlow(d, pos, 0n)).rejects.toThrow(/more than 0/);
  });
  it("with open trades a withdraw refreshes first and passes the open markets after the fixed accounts", async () => {
    const w = nftWorld({ legs: true }), sent: Plan[] = [];
    await withdrawFromPositionFlow(deps(mkCtx(w), w.holder, sent), (await held(w)).pos, 1_000_000n);
    const [usdc, refresh, ix] = sent[0].instructions; expect(isMakeUsdc(usdc, w)).toBe(true);
    expect([refresh.programId.equals(w.core), ix.programId.equals(w.program), u64At(ix.data, 1), ix.keys.length]).toEqual([true, true, 1_000_000n, 12]);
    expect(metas(ix)[11]).toEqual([w.market.toBase58(), ""]);
  });
  it("a Core withdrawal that pays another account, another position or another amount is refused, not wrapped", async () => {
    const w = nftWorld(), client = clientOf(w), dest = ata(w.quote, w.holder.publicKey);
    const h = { rec: w.rec, holder: w.holder.publicKey, holderTok: w.holderTok, percolator: w.core, custodyPda: w.pda };
    const core = await client.withdraw({ portfolio: w.portfolio, owner: w.pda, destToken: dest, amount: 5n });
    const ask = { dex: w.dex, portfolio: w.portfolio, destToken: dest, amount: 5n };
    expect(wrapCoreWithdraw(w.program, h, core, ask)).toHaveLength(1);
    for (const bad of [{ ...ask, destToken: k() }, { ...ask, portfolio: k() }, { ...ask, amount: 6n }]) expect(() => wrapCoreWithdraw(w.program, h, core, bad)).toThrow(/Core withdrawal/);
    expect(() => wrapCoreWithdraw(w.program, { ...h, custodyPda: k() }, core, ask)).toThrow(/not for this position/);
  });
  it("redeem = withdraw everything + Op 5 (IFACE's accounts) in ONE transaction; a position with open trades is refused first", async () => {
    const w = nftWorld(), sent: Plan[] = [];
    await redeemPositionFlow(deps(mkCtx(w), w.holder, sent), (await held(w)).pos);
    expect(sent).toHaveLength(1);
    expect(isMakeUsdc(sent[0].instructions[0], w)).toBe(true); expect(sent[0].instructions.slice(1).map((i) => [i.programId.equals(w.program), i.data[0]])).toEqual([[true, 1], [true, 5]]);
    const close = sent[0].instructions[2];
    expect([...close.data]).toEqual([5]);
    expect(metas(close)).toEqual(want([w.rec, "w"], [w.holder.publicKey, "ws"], [w.holderTok, "w"], [w.core, ""], [w.pda, "w"], [w.portfolio, "w"], [w.nft, "w"], [TOKEN_PROGRAM_ID, ""], [SystemProgram.programId, ""]));
    const t = nftWorld({ legs: true }), s2: Plan[] = [];
    await expect(redeemPositionFlow(deps(mkCtx(t), t.holder, s2), (await held(t)).pos)).rejects.toThrow(/open trades/);
    expect(s2).toHaveLength(0);
    const empty = nftWorld({ capital: 0n }), s3: Plan[] = [];
    await redeemPositionFlow(deps(mkCtx(empty), empty.holder, s3), (await held(empty)).pos);
    expect(s3[0].instructions.map((i) => i.data[0])).toEqual([5]);
    const cleared = nftWorld({ capital: 0n, closedGain: 0n }), s4: Plan[] = [];
    await redeemPositionFlow(deps(mkCtx(cleared), cleared.holder, s4), (await held(cleared)).pos);
    expect(s4[0].instructions.map((i) => [i.programId.equals(cleared.core), i.data[0]])).toEqual([[true, 10], [false, 5]]);
  });
  it("redeem is refused while a closed trade's profit is not paid", async () => {
    const w = nftWorld({ closedGain: 3n }), sent: Plan[] = [];
    await expect(redeemPositionFlow(deps(mkCtx(w), w.holder, sent), (await held(w)).pos)).rejects.toThrow(/has not paid yet/);
    expect(sent).toHaveLength(0);
  });
  it("a chain refusal is named by the failing program: custody 980 = progMismatch, FeedRelay 980 = notUpgradeAuth (same code, different program)", async () => {
    const w = nftWorld(), pos = (await held(w)).pos, relay = k();
    const refuse = (pid: PublicKey) => {
      const ctx = mkCtx(w); (ctx.dep as { feedRelay?: PublicKey }).feedRelay = relay;
      return deps(ctx, w.holder, [], { sender: (async () => { throw Object.assign(new Error("Simulation failed: custom program error: 0x3d4"), { logs: [`Program ${pid.toBase58()} failed: custom program error: 0x3d4`] }); }) as never });
    };
    await expect(withdrawFromPositionFlow(refuse(w.program), pos)).rejects.toMatchObject({ code: 980, message: expect.stringContaining("custody.progMismatch (980)") });
    await expect(withdrawFromPositionFlow(refuse(relay), pos)).rejects.toMatchObject({ code: 980, message: expect.stringContaining("relay.notUpgradeAuth (980)") });
  });
});

// ------------------------------------------------------------------------------------------------------------- the panel
const dataOf = async (w: Nft | null, over: Record<string, unknown> = {}) => ({
  held: w ? await readHeldPositions(mkCtx(w), w.holder.publicKey) : [], error: null, refresh: async () => {}, busy: null, status: null, actionError: null, 
  mint: ended(), deposit: ended(), withdraw: ended(), redeem: vi.fn(async () => {}), ...over,
});
describe("Position NFT panel", () => {
  it("empty wallet: says so; Mint works with and without funds (blank = none) and is off for garbage", async () => {
    const d = await dataOf(null);
    render(<PositionNftList data={d as never} connected />);
    expect(screen.getByTestId("nft-empty")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("nft-mint")); expect(d.mint).toHaveBeenLastCalledWith(undefined, expect.any(Function));
    fireEvent.change(screen.getByTestId("nft-mint-amount"), { target: { value: "12.5" } }); fireEvent.click(screen.getByTestId("nft-mint")); expect(d.mint).toHaveBeenLastCalledWith(12_500_000n, expect.any(Function));
    fireEvent.change(screen.getByTestId("nft-mint-amount"), { target: { value: "abc" } }); expect(screen.getByTestId("nft-mint")).toBeDisabled();
  });
  it("a held NFT shows funds / margin / trades; add, withdraw (blank = all) and redeem call the hook; redeem is off while trades are open, with the reason", async () => {
    const w = nftWorld({ legs: true }), d = await dataOf(w), rec = w.rec.toBase58();
    render(<PositionNftList data={d as never} connected />);
    expect([screen.getByTestId(`nft-capital-${rec}`).textContent, screen.getByTestId(`nft-margin-${rec}`).textContent, screen.getByTestId(`nft-trades-${rec}`).textContent]).toEqual(["$400", "$50", "1"]);
    expect(screen.getByTestId(`nft-redeem-${rec}`)).toBeDisabled();
    expect(screen.getByTestId(`nft-redeem-reason-${rec}`)).toBeInTheDocument();
    fireEvent.change(screen.getByTestId(`nft-add-amount-${rec}`), { target: { value: "3" } }); fireEvent.click(screen.getByTestId(`nft-add-${rec}`));
    expect(d.deposit).toHaveBeenCalledWith(expect.objectContaining({ rec: w.rec }), 3_000_000n, expect.any(Function));
    fireEvent.click(screen.getByTestId(`nft-withdraw-${rec}`)); expect(d.withdraw).toHaveBeenLastCalledWith(expect.anything(), undefined, expect.any(Function));
    fireEvent.change(screen.getByTestId(`nft-withdraw-amount-${rec}`), { target: { value: "1.5" } }); fireEvent.click(screen.getByTestId(`nft-withdraw-${rec}`)); expect(d.withdraw).toHaveBeenLastCalledWith(expect.anything(), 1_500_000n, expect.any(Function));
    expect(screen.queryByTestId(`nft-sell-${rec}`)).toBeNull();
  });
  it("a flat NFT can be redeemed", async () => {
    const w = nftWorld(), d = await dataOf(w), rec = w.rec.toBase58();
    render(<PositionNftList data={d as never} connected />);
    fireEvent.click(screen.getByTestId(`nft-redeem-${rec}`)); expect(d.redeem).toHaveBeenCalledTimes(1);
  });
  it("disconnected: nothing can be pressed", async () => {
    render(<PositionNftList data={(await dataOf(null)) as never} connected={false} />);
    expect(screen.getByTestId("nft-mint")).toBeDisabled();
  });
});
