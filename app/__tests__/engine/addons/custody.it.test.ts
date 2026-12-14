// @vitest-environment node
/**
 * Position NFT custody journey (Companions.PositionCustody v2 next to Toly's unmodified Core), local validator.
 * USER steps go only through the app's adapter + custody flows with wallets from makeUser(); the only raw transactions are the
 * negative checks (a plain SPL transfer of the frozen NFT) and conservation reads.
 * Run: IT_LABEL=custody IT_PORT=19953 ~/leanmig/work/lean-app-it/addons-stack.sh npx vitest run __tests__/engine/addons/custody.it.test.ts --testTimeout=600000 --hookTimeout=300000
 */
import { describe, it, expect, beforeAll } from "vitest";
import { Keypair, PublicKey, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import { createTransferInstruction, createBurnInstruction, getAccount, getMint, createAccount as createTokAccount } from "@solana/spl-token";
import { parseDex, parsePortfolio } from "@percolator/lean";
import { __setEngineForTest } from "@/lib/engine/config";
import { createEngineAdapter } from "@/lib/engine/loader";
import type { LeanAdapter } from "@/lib/engine/lean";
import { sizeForNotional } from "@/lib/engine/flows";
import { addonDeploymentFromManifest } from "@/lib/engine/addons/deployment";
import type { AddonFlowDeps, AddonsContext } from "@/lib/engine/addons/context";
import { deriveCustodyPda, parseCustodyRec } from "@/lib/engine/addons/vendor/custody";
import {
  mintPositionFlow, openThroughNftFlow, closeThroughNftFlow, withdrawFromPositionFlow, transferPositionFlow, closePositionNftFlow, depositToPositionFlow,
} from "@/lib/engine/addons/custody/flows";
import { listHeldPositions, checkBeforeBuy } from "@/lib/engine/addons/custody/reads";
import type { PositionRef } from "@/lib/engine/addons/custody/plans";
import { enabled, loadStack, makeUser, usd, note, expectRefusal, retry, type Stack } from "./harness";
import { setupCustody } from "./setup/custody";

describe.skipIf(!enabled)("position NFT custody journey (local validator)", () => {
  let s: Stack, ctx: AddonsContext, lean: LeanAdapter, program: PublicKey, mint: PublicKey;
  let alice: Awaited<ReturnType<typeof makeUser>>, bob: typeof alice, eve: typeof alice;
  const deps = (u: typeof alice): AddonFlowDeps => ({ ctx, wallet: u.wallet });
  const acct = async (k: PublicKey) => (await s.conn.getAccountInfo(k, "confirmed"))?.data as Buffer;

  /** SPL vault == Dex V == C+I+R+F+B (Toly's invariant), checked after every money step */
  const conservation = async (what: string) => {
    const dex = parseDex(await acct(lean.deployment.dex)), v = (await lean.client.vaultAccounts()).vault;
    const spl = BigInt((await s.conn.getTokenAccountBalance(v, "confirmed")).value.amount);
    const sum = dex.totalCapital + dex.totalInsurance + dex.totalResidual + dex.totalRewards + dex.totalBuffer;
    expect(spl, `${what}: SPL vault == V`).toBe(dex.vaultBalance);
    expect(sum, `${what}: V == C+I+R+F+B`).toBe(dex.vaultBalance);
    note(`custody ${what}: conservation ok V=${dex.vaultBalance}`);
  };

  let pos: PositionRef, aliceTok: PublicKey, nftMint: PublicKey, portfolio: PublicKey, pda: PublicKey, bobTok: PublicKey;

  beforeAll(async () => {
    __setEngineForTest("lean");
    s = loadStack();
    const part = await setupCustody(s);
    lean = (await createEngineAdapter(s.conn, s.leanManifest)) as unknown as LeanAdapter;
    ctx = { conn: s.conn, lean, dep: addonDeploymentFromManifest(part) };
    program = ctx.dep.custody!.program;
    mint = (await lean.info()).quoteMint;
    alice = await makeUser(s, mint, { sol: 2, usdc: 500 });
    bob = await makeUser(s, mint, { sol: 1, usdc: 0 });
    eve = await makeUser(s, mint, { sol: 1, usdc: 50 });
  });

  it("C1 mint: alice mints a position NFT and funds it with $100 (two prompts); the new account belongs to the custody program, the NFT is frozen in alice's wallet", async () => {
    const p0 = alice.prompts.length, bal0 = await alice.balance();
    const r = await mintPositionFlow(deps(alice), { deposit: usd(100) });
    note(`C1 mint prompts=${alice.prompts.length - p0} (${alice.prompts.slice(p0).join(" | ")})`);
    expect(alice.prompts.length - p0).toBe(2);
    expect(bal0 - (await alice.balance())).toBe(usd(100));
    pda = deriveCustodyPda(program, r.rec)[0]; nftMint = r.nftMint; portfolio = r.portfolio;
    const pf = parsePortfolio(await acct(portfolio)), rec = parseCustodyRec(await acct(r.rec));
    expect(pf.owner.equals(pda)).toBe(true);
    expect(pf.owner.equals(alice.kp.publicKey)).toBe(false);
    expect(rec.portfolio.equals(portfolio) && rec.nftMint.equals(nftMint)).toBe(true);
    expect(pf.capital).toBe(usd(100));
    const m = await getMint(s.conn, nftMint, "confirmed");
    expect(m.supply).toBe(1n); expect(m.decimals).toBe(0); expect(m.mintAuthority).toBeNull(); expect(m.freezeAuthority!.equals(pda)).toBe(true);
    const held = await listHeldPositions(ctx, alice.kp.publicKey);
    expect(held).toHaveLength(1);
    pos = { rec: held[0].rec, record: held[0].record, holderTok: held[0].holderTok }; aliceTok = held[0].holderTok;
    const t = await getAccount(s.conn, aliceTok, "confirmed");
    expect(t.amount).toBe(1n); expect(t.isFrozen).toBe(true); expect(t.owner.equals(alice.kp.publicKey)).toBe(true);
    expect(held[0].account!.capital).toBe(usd(100));
    expect(held[0].account!.equity).toBe(usd(100));
    expect(held[0].account!.owner.equals(pda)).toBe(true);
    await conservation("after mint+deposit");
  });

  it("C2 the buyer check passes on the fresh position (no problems), and rejects a record that is not ours", async () => {
    const chk = await checkBeforeBuy(ctx, pos.rec);
    expect(chk.problems).toEqual([]); expect(chk.ok).toBe(true);
    expect(chk.seller!.equals(alice.kp.publicKey)).toBe(true);
    expect((await checkBeforeBuy(ctx, nftMint)).ok).toBe(true); // an NFT mint address resolves to the same record
    const bogus = await checkBeforeBuy(ctx, Keypair.generate().publicKey);
    expect(bogus.ok).toBe(false); expect(bogus.problems.length).toBeGreaterThan(0);
  });

  it("C3 trade through custody: alice opens a ~$20 ETH long with the NFT as her key; the position shows on the position's own account", async () => {
    const mk = (await lean.getMarkets()).find((m) => m.symbol === "ETH")!;
    const p0 = alice.prompts.length;
    const r = await openThroughNftFlow(deps(alice), pos, { marketId: "ETH", side: "long", size: sizeForNotional(usd(20), mk.markPrice) });
    note(`C3 fills=${r.signatures.length} prompts=${alice.prompts.length - p0} filled=${r.filled}/${r.wanted}`);
    expect(alice.prompts.length - p0).toBe(r.signatures.length); // one prompt per fill
    expect(r.filled * 100n).toBeGreaterThanOrEqual(r.wanted * 97n);
    const a = (await lean.getAccount(portfolio))!;
    const p = a.positions.find((x) => x.symbol === "ETH")!;
    expect(p.side).toBe("long");
    expect(p.notional).toBeGreaterThan(usd(18)); expect(p.notional).toBeLessThan(usd(22));
    expect(a.owner.equals(pda)).toBe(true);
    expect(a.equity).toBeGreaterThan(usd(97)); expect(a.equity).toBeLessThan(usd(100.01));
    await conservation("after custody trade");
  });

  it("R1 refusals before the sale: a non-holder cannot send the NFT (982), a wrong token account cannot trade (982), a plain token transfer of the frozen NFT is refused by the token program", async () => {
    // eve signs as holder with alice's token account
    await expectRefusal(transferPositionFlow(deps(eve), pos, eve.kp.publicKey), 982);
    // eve's own empty NFT-mint account in the holder slot
    const eveNft = await retry(() => createTokAccount(s.conn, s.funder, nftMint, eve.kp.publicKey, Keypair.generate(), { commitment: "confirmed" }));
    const mk = (await lean.getMarkets()).find((m) => m.symbol === "ETH")!;
    const wrongTok = await expectCode(openThroughNftFlow(deps(eve), { ...pos, holderTok: eveNft }, { marketId: "ETH", side: "short", size: sizeForNotional(usd(5), mk.markPrice) }));
    note(`R1 wrong-holder-account trade refused with ${wrongTok}`);
    expect([982, 986]).toContain(wrongTok);
    // alice's USDC token account in the holder slot (wrong mint)
    const wrongMint = await expectCode(withdrawFromPositionFlow(deps(alice), { ...pos, holderTok: alice.tok }, usd(1)));
    note(`R1 wrong-mint-account withdraw refused with ${wrongMint}`);
    expect([982, 986]).toContain(wrongMint);
    // plain SPL transfer of the frozen NFT: the token program refuses (AccountFrozen = 0x11), custody never sees it
    const dest = await retry(() => createTokAccount(s.conn, s.funder, nftMint, bob.kp.publicKey, Keypair.generate(), { commitment: "confirmed" }));
    const err = await sendAndConfirmTransaction(s.conn, new Transaction().add(createTransferInstruction(aliceTok, dest, alice.kp.publicKey, 1n)), [alice.kp]).then(() => null, (e) => e);
    expect(String(err?.message ?? err) + (err?.logs ?? []).join(" ")).toMatch(/custom program error: 0x11|AccountFrozen|frozen/i);
    note(`R1 plain SPL transfer refused: ${String(err?.message ?? err).replace(/\s+/g, " ").slice(0, 160)}`);
    const burn = await sendAndConfirmTransaction(s.conn, new Transaction().add(createBurnInstruction(aliceTok, nftMint, alice.kp.publicKey, 1n)), [alice.kp]).then(() => null, (e) => e);
    expect(burn).not.toBeNull();
    expect((await getAccount(s.conn, aliceTok, "confirmed")).amount).toBe(1n);
  });

  it("T1 transfer: alice sends the NFT to bob in ONE prompt; the account is still custody's, the NFT sits frozen in bob's wallet, nothing is bound to the position, and bob's check passes", async () => {
    const p0 = alice.prompts.length, bobBefore = await bob.balance();
    const r = await transferPositionFlow(deps(alice), pos, bob.kp.publicKey);
    expect(alice.prompts.length - p0).toBe(1);
    bobTok = r.destToken;
    const pf = parsePortfolio(await acct(portfolio));
    expect(pf.owner.equals(pda)).toBe(true);
    expect(pf.matcherCtx.equals(PublicKey.default)).toBe(true);
    const bt = await getAccount(s.conn, bobTok, "confirmed"), at = await getAccount(s.conn, aliceTok, "confirmed");
    expect(bt.amount).toBe(1n); expect(bt.isFrozen).toBe(true); expect(bt.owner.equals(bob.kp.publicKey)).toBe(true);
    expect(at.amount).toBe(0n);
    expect(await bob.balance()).toBe(bobBefore); // bob paid nothing, needed nothing
    const chk = await checkBeforeBuy(ctx, pos.rec);
    expect(chk.problems).toEqual([]); expect(chk.seller!.equals(bob.kp.publicKey)).toBe(true);
    expect(await listHeldPositions(ctx, alice.kp.publicKey)).toHaveLength(0);
    const held = await listHeldPositions(ctx, bob.kp.publicKey);
    expect(held).toHaveLength(1); expect(held[0].holderTok.equals(bobTok)).toBe(true);
    expect(held[0].account!.positions[0].symbol).toBe("ETH");
    await conservation("after transfer");
  });

  it("R2 alice (the seller) can no longer trade or withdraw: 982 notHolder, nothing moves", async () => {
    const cap0 = (await lean.getAccount(portfolio))!.capital, bal0 = await alice.balance();
    const mk = (await lean.getMarkets()).find((m) => m.symbol === "ETH")!;
    await expectRefusal(openThroughNftFlow(deps(alice), pos, { marketId: "ETH", side: "long", size: sizeForNotional(usd(5), mk.markPrice) }), 982);
    await expectRefusal(closeThroughNftFlow(deps(alice), pos, { marketId: "ETH" }), 982);
    await expectRefusal(withdrawFromPositionFlow(deps(alice), pos, usd(1)), 982);
    await expectRefusal(transferPositionFlow(deps(alice), pos, alice.kp.publicKey), 982);
    await expectRefusal(closePositionNftFlow(deps(alice), pos), 982);
    expect((await lean.getAccount(portfolio))!.capital).toBe(cap0);
    expect(await alice.balance()).toBe(bal0);
  });

  it("W1 bob (the new holder) closes the position and withdraws everything to his wallet: the wallet gets exactly the capital shown; measured cost recorded", async () => {
    const bpos: PositionRef = { ...pos, holderTok: bobTok };
    const before = (await lean.getAccount(portfolio))!;
    const r = await closeThroughNftFlow(deps(bob), bpos, { marketId: "ETH" });
    expect(r.account.positions).toHaveLength(0);
    const bal0 = await bob.balance();
    const w = await withdrawFromPositionFlow(deps(bob), bpos);
    const got = (await bob.balance()) - bal0;
    expect(got).toBe(r.account.capital); // exactly the capital after the close/settle
    expect(w.account.capital).toBe(0n);
    const cost = usd(100) - got;
    note(`W1 bob got ${got} atoms of the $100 deposit; round trip (fee + spread, price static) cost ${cost} atoms; equity before close ${before.equity}`);
    expect(got).toBeGreaterThan(usd(97)); expect(got).toBeLessThan(usd(100.01));
    await conservation("after bob's close + withdraw");
  });

  it("B1 bob burns the NFT: Close removes the record and the trading account, burns the NFT and pays the rent to bob", async () => {
    const sol0 = BigInt(await s.conn.getBalance(bob.kp.publicKey, "confirmed"));
    const bpos: PositionRef = { ...pos, holderTok: bobTok };
    await closePositionNftFlow(deps(bob), bpos);
    expect((await getMint(s.conn, nftMint, "confirmed")).supply).toBe(0n);
    expect(await s.conn.getAccountInfo(pos.rec, "confirmed")).toBeNull();
    expect(await s.conn.getAccountInfo(portfolio, "confirmed")).toBeNull();
    expect(await s.conn.getAccountInfo(bobTok, "confirmed")).toBeNull();
    const sol1 = BigInt(await s.conn.getBalance(bob.kp.publicKey, "confirmed"));
    note(`B1 bob SOL delta after burn ${sol1 - sol0} lamports (rent back less tx fee)`);
    expect(sol1).toBeGreaterThan(sol0);
    expect(await listHeldPositions(ctx, bob.kp.publicKey)).toHaveLength(0);
    await conservation("end");
  });

  it("D1 deposit into a position NFT (extra funds by the holder, no custody call) is a plain Core deposit", async () => {
    const r = await mintPositionFlow(deps(alice));
    const held = (await listHeldPositions(ctx, alice.kp.publicKey)).find((h) => h.rec.equals(r.rec))!;
    await depositToPositionFlow(deps(alice), held, usd(10));
    expect((await lean.getAccount(r.portfolio))!.capital).toBe(usd(10));
    await closeAndBurn(held);
  });

  async function closeAndBurn(p: PositionRef) {
    await withdrawFromPositionFlow(deps(alice), p);
    await closePositionNftFlow(deps(alice), p);
  }
});

async function expectCode(p: Promise<unknown>): Promise<number | null> {
  try { await p; } catch (e: any) { return e?.code ?? null; }
  throw new Error("expected a refusal but the call succeeded");
}
