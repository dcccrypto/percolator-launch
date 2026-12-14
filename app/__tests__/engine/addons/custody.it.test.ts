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
import { deriveCustodyPda, parseCustodyRec, readPositionState } from "@/lib/engine/addons/vendor/custody";
import {
  mintPositionFlow, openThroughNftFlow, closeThroughNftFlow, withdrawFromPositionFlow, closePositionNftFlow, depositToPositionFlow,
} from "@/lib/engine/addons/custody/flows";
import { OPEN_POSITION_SALE_BLOCKED, acceptOfferFlow, createSaleOfferFlow, decodeOffer, encodeOffer, inspectOffer } from "@/lib/engine/addons/custody/offers";
import { EngineRefusal, errorCodeOf } from "@/lib/engine/send";
import { listHeldPositions, checkBeforeBuy } from "@/lib/engine/addons/custody/reads";
import { planSaleInstructions, type PositionRef } from "@/lib/engine/addons/custody/plans";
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
    bob = await makeUser(s, mint, { sol: 1, usdc: 60 });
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

  it("R4 policy: the app refuses to OFFER a position with an open trade (before any wallet prompt)", async () => {
    const a0 = alice.prompts.length;
    await expect(createSaleOfferFlow(deps(alice), pos, { to: bob.kp.publicKey, price: usd(30) })).rejects.toThrow(/not safe yet/);
    expect(alice.prompts.length).toBe(a0);
    const held = (await listHeldPositions(ctx, alice.kp.publicKey))[0];
    expect(held.account!.positions).toHaveLength(1); // she can still hold / trade / close it herself
  });

  it("F1 alice closes the trade through the NFT (the app settles it): the position is flat and funded, ready to sell", async () => {
    const r = await closeThroughNftFlow(deps(alice), pos, { marketId: "ETH" });
    expect(r.account.positions).toHaveLength(0);
    const st = await readPositionState(s.conn, program, pos.rec);
    expect(st.legCount).toBe(0);
    note(`F1 flat: capital ${st.capital} totalIm ${st.totalIm}`);
    await conservation("after alice's close");
  });

  it("R4b a hand-made offer whose guard allows open trades is BLOCKED by inspectOffer with the plain text, and the buyer's app refuses to sign it", async () => {
    const o = await createSaleOfferFlow(deps(alice), pos, { to: bob.kp.publicKey, price: usd(1), guard: { minCapital: 0n, maxTotalIm: 1_000_000_000n, maxLegs: 1 } });
    const v = await inspectOffer(ctx, o.offer, bob.kp.publicKey, { agreed: { minCapital: 0n, maxTotalIm: 1_000_000_000n, maxLegs: 1 } }); // even if the buyer "agreed" to the weak guard
    expect(v.ok).toBe(false); expect(v.problems).toContain(OPEN_POSITION_SALE_BLOCKED);
    const b0 = bob.prompts.length;
    await expect(acceptOfferFlow(deps(bob), o.offer, { agreed: { minCapital: 0n, maxTotalIm: 1_000_000_000n, maxLegs: 1 } })).rejects.toThrow(/Not signing/);
    expect(bob.prompts.length).toBe(b0);
  });

  it("R1 refusals before the sale: a wrong token account cannot trade (982), a plain token transfer or burn of the frozen NFT is refused by the token program", async () => {
    const eveNft = await retry(() => createTokAccount(s.conn, s.funder, nftMint, eve.kp.publicKey, Keypair.generate(), { commitment: "confirmed" }));
    const mk = (await lean.getMarkets()).find((m) => m.symbol === "ETH")!;
    const wrongTok = await expectCode(openThroughNftFlow(deps(eve), { ...pos, holderTok: eveNft }, { marketId: "ETH", side: "short", size: sizeForNotional(usd(5), mk.markPrice) }));
    note(`R1 wrong-holder-account trade refused with ${wrongTok}`);
    expect([982, 986]).toContain(wrongTok);
    const wrongMint = await expectCode(withdrawFromPositionFlow(deps(alice), { ...pos, holderTok: alice.tok }, usd(1)));
    note(`R1 wrong-mint-account withdraw refused with ${wrongMint}`);
    expect([982, 986]).toContain(wrongMint);
    const dest = await retry(() => createTokAccount(s.conn, s.funder, nftMint, bob.kp.publicKey, Keypair.generate(), { commitment: "confirmed" }));
    const err = await sendAndConfirmTransaction(s.conn, new Transaction().add(createTransferInstruction(aliceTok, dest, alice.kp.publicKey, 1n)), [alice.kp]).then(() => null, (e) => e);
    expect(String(err?.message ?? err) + (err?.logs ?? []).join(" ")).toMatch(/custom program error: 0x11|AccountFrozen|frozen/i);
    note(`R1 plain SPL transfer refused: ${String(err?.message ?? err).replace(/\s+/g, " ").slice(0, 160)}`);
    const burn = await sendAndConfirmTransaction(s.conn, new Transaction().add(createBurnInstruction(aliceTok, nftMint, alice.kp.publicKey, 1n)), [alice.kp]).then(() => null, (e) => e);
    expect(burn).not.toBeNull();
    expect((await getAccount(s.conn, aliceTok, "confirmed")).amount).toBe(1n);
  });

  it("R3 forged / unsafe offers: a non-holder's offer (982 on chain, flagged before), a Transfer without the new owner's signature, an expired offer, and guards weaker than agreed are all caught", async () => {
    // eve (not the holder) offers alice's NFT to bob
    const forged = await createSaleOfferFlow(deps(eve), pos, { to: bob.kp.publicKey, price: usd(5) });
    const v = await inspectOffer(ctx, forged.offer, bob.kp.publicKey);
    expect(v.ok).toBe(false); expect(v.problems.join(" ")).toMatch(/does not hold/);
    const b0 = bob.prompts.length;
    await expect(acceptOfferFlow(deps(bob), forged.offer)).rejects.toThrow(/Not signing/);
    expect(bob.prompts.length).toBe(b0); // refused BEFORE any wallet prompt
    const raw = decodeOffer(forged.offer).tx; raw.partialSign(bob.kp);
    const e1 = await s.conn.sendRawTransaction(raw.serialize()).then(() => null, (e) => e);
    note(`R3 non-holder offer forced onto the chain: code ${errorCodeOf(e1)}`);
    expect(errorCodeOf(e1)).toBe(982);
    // alice's Transfer built WITHOUT the new owner signing: the transaction cannot be valid
    const info = await lean.info(), destTok = Keypair.generate(), bh = await s.conn.getLatestBlockhash("confirmed");
    const t = new Transaction({ feePayer: alice.kp.publicKey, blockhash: bh.blockhash, lastValidBlockHeight: bh.lastValidBlockHeight });
    t.add(...planSaleInstructions(ctx, pos, { seller: alice.kp.publicKey, buyer: bob.kp.publicKey, destTok: destTok.publicKey, guard: null, price: 0n, quoteMint: info.quoteMint, quoteDecimals: 6, rentLamports: await s.conn.getMinimumBalanceForRentExemption(165), destOwnerSigns: false }));
    t.partialSign(alice.kp, destTok);
    const e2 = await s.conn.sendRawTransaction(t.serialize()).then(() => null, (e) => e);
    note(`R3 transfer without the new owner's signature: ${String(e2?.message ?? e2).replace(/\s+/g, " ").slice(0, 200)}`);
    expect(e2).not.toBeNull();
    expect((await getAccount(s.conn, aliceTok, "confirmed")).amount).toBe(1n);
    // expired offer
    const ok = await createSaleOfferFlow(deps(alice), pos, { to: bob.kp.publicKey, price: usd(1) });
    const expired = encodeOffer(decodeOffer(ok.offer).tx, 1);
    expect((await inspectOffer(ctx, expired, bob.kp.publicKey)).problems.join(" ")).toMatch(/expired/);
    // guards weaker than what bob agreed to (today's state): minCapital halved / no guard / maxLegs raised
    const weak = [
      { name: "min capital halved", g: { minCapital: usd(50), maxTotalIm: 1_000_000_000n, maxLegs: 1 }, re: /minCapital/ },
      { name: "no guard", g: null, re: /no guard/ },
      { name: "margin cap raised", g: { minCapital: usd(100), maxTotalIm: 1_000_000_000_000n, maxLegs: 1 }, re: /maxTotalIm/ },
      { name: "more legs allowed", g: { minCapital: usd(100), maxTotalIm: 1_000_000_000n, maxLegs: 8 }, re: /maxLegs/ },
    ];
    for (const w of weak) {
      const o = await createSaleOfferFlow(deps(alice), pos, { to: bob.kp.publicKey, price: usd(1), guard: w.g });
      const r = await inspectOffer(ctx, o.offer, bob.kp.publicKey);
      note(`R3 weak guard (${w.name}): ok=${r.ok} problems=${r.problems.join(" | ")}`);
      expect(r.ok, w.name).toBe(false); expect(r.problems.join(" "), w.name).toMatch(w.re);
    }
    // and the default offer is acceptable
    const good = await inspectOffer(ctx, ok.offer, bob.kp.publicKey);
    expect(good.problems).toEqual([]); expect(good.ok).toBe(true);
  });

  it("T1 guard: alice offers, then withdraws capital before it lands; the chain refuses the sale with 993 and nothing moves", async () => {
    const offer = await createSaleOfferFlow(deps(alice), pos, { to: bob.kp.publicKey, price: usd(30) });
    await withdrawFromPositionFlow(deps(alice), pos, usd(10)); // the seller changes the position after the offer
    const view = await inspectOffer(ctx, offer.offer, bob.kp.publicKey);
    note(`T1 after the seller withdrew: warnings=${view.warnings.join(" | ")}`);
    expect(view.warnings.join(" ")).toMatch(/no longer has the funds/);
    const bobBal = await bob.balance(), aliceBal = await alice.balance();
    const err = await acceptOfferFlow(deps(bob), offer.offer).then(() => null, (e) => e);
    expect(err).toBeInstanceOf(EngineRefusal);
    expect((err as EngineRefusal).code).toBe(993);
    expect((err as EngineRefusal).message).toMatch(/guardFailed/);
    expect(await bob.balance()).toBe(bobBal); expect(await alice.balance()).toBe(aliceBal);
    expect((await getAccount(s.conn, aliceTok, "confirmed")).amount).toBe(1n);
    await conservation("after the refused sale");
  });

  it("T2 sale: alice sells the flat, funded position to bob for $30 in ONE transaction (seller: 1 prompt, buyer: 1 prompt); seller is paid, buyer holds the NFT, the account is still custody's with no matcher binding", async () => {
    const a0 = alice.prompts.length, b0 = bob.prompts.length, aBal = await alice.balance(), bBal = await bob.balance();
    const offer = await createSaleOfferFlow(deps(alice), pos, { to: bob.kp.publicKey, price: usd(30) });
    expect(alice.prompts.length - a0).toBe(1);
    // the buyer's side: inspect first (shows price, funds, margin, legs), then co-sign
    const view = await inspectOffer(ctx, offer.offer, bob.kp.publicKey);
    expect(view.problems).toEqual([]); expect(view.warnings).toEqual([]);
    expect(view.price).toBe(usd(30));
    expect(view.state!.capital).toBe((await lean.getAccount(portfolio))!.capital); expect(view.state!.capital).toBeLessThan(usd(90.1)); expect(view.state!.legCount).toBe(0); expect(view.account!.positions).toHaveLength(0); expect(view.guard).toEqual({ minCapital: view.state!.capital, maxTotalIm: view.state!.totalIm, maxLegs: 0 });
    expect(view.seller!.equals(alice.kp.publicKey)).toBe(true);
    const r = await acceptOfferFlow(deps(bob), offer.offer);
    expect(bob.prompts.length - b0).toBe(1);
    note(`T2 sale landed ${r.signature}; offer tx ${bob.prompts[bob.prompts.length - 1]}`);
    expect((await alice.balance()) - aBal).toBe(usd(30));
    expect(bBal - (await bob.balance())).toBe(usd(30));
    bobTok = offer.destToken;
    const pf = parsePortfolio(await acct(portfolio));
    expect(pf.owner.equals(pda)).toBe(true);
    expect(pf.matcherCtx.equals(PublicKey.default)).toBe(true);
    const bt = await getAccount(s.conn, bobTok, "confirmed"), at = await getAccount(s.conn, aliceTok, "confirmed");
    expect(bt.amount).toBe(1n); expect(bt.isFrozen).toBe(true); expect(bt.owner.equals(bob.kp.publicKey)).toBe(true);
    expect(at.amount).toBe(0n);
    const chk = await checkBeforeBuy(ctx, pos.rec);
    expect(chk.problems).toEqual([]); expect(chk.seller!.equals(bob.kp.publicKey)).toBe(true);
    expect(await listHeldPositions(ctx, alice.kp.publicKey)).toHaveLength(0);
    const held = await listHeldPositions(ctx, bob.kp.publicKey);
    expect(held).toHaveLength(1); expect(held[0].holderTok.equals(bobTok)).toBe(true);
    // the same offer cannot be replayed
    const replay = await acceptOfferFlow(deps(bob), offer.offer).then(() => null, (e) => e);
    expect(replay).not.toBeNull();
    await conservation("after the sale");
  });

  it("R2 alice (the seller) can no longer trade or withdraw: 982 notHolder, nothing moves; an offer she still signs is refused on chain with 982", async () => {
    const cap0 = (await lean.getAccount(portfolio))!.capital, bal0 = await alice.balance();
    const mk = (await lean.getMarkets()).find((m) => m.symbol === "ETH")!;
    await expectRefusal(openThroughNftFlow(deps(alice), pos, { marketId: "ETH", side: "long", size: sizeForNotional(usd(5), mk.markPrice) }), 982);
    await expectRefusal(withdrawFromPositionFlow(deps(alice), pos, usd(1)), 982);
    await expectRefusal(closePositionNftFlow(deps(alice), pos), 982);
    const again = await createSaleOfferFlow(deps(alice), pos, { to: eve.kp.publicKey, price: usd(1) });
    const raw = decodeOffer(again.offer).tx; raw.partialSign(eve.kp);
    const e = await s.conn.sendRawTransaction(raw.serialize()).then(() => null, (x) => x);
    expect(errorCodeOf(e)).toBe(982);
    expect((await lean.getAccount(portfolio))!.capital).toBe(cap0);
    expect(await alice.balance()).toBe(bal0);
  });

  it("W1 bob (the new holder) trades through it, closes and withdraws everything to his wallet: the wallet gets exactly the capital shown; measured cost recorded", async () => {
    const bpos: PositionRef = { ...pos, holderTok: bobTok };
    const mk = (await lean.getMarkets()).find((m) => m.symbol === "ETH")!;
    const before = (await lean.getAccount(portfolio))!;
    await openThroughNftFlow(deps(bob), bpos, { marketId: "ETH", side: "long", size: sizeForNotional(usd(10), mk.markPrice) });
    expect((await lean.getAccount(portfolio))!.positions).toHaveLength(1);
    const r = await closeThroughNftFlow(deps(bob), bpos, { marketId: "ETH" });
    expect(r.account.positions).toHaveLength(0);
    const bal0 = await bob.balance();
    const w = await withdrawFromPositionFlow(deps(bob), bpos);
    const got = (await bob.balance()) - bal0;
    expect(got).toBe(r.account.capital); // exactly the capital after the close/settle
    expect(w.account.capital).toBe(0n);
    const cost = before.equity - got;
    note(`W1 bob got ${got} atoms of the position's equity ${before.equity}; a $10 round trip (fee + spread, price static) cost ${cost} atoms`);
    expect(got).toBeGreaterThan(before.equity - usd(1)); expect(got).toBeLessThan(before.equity + usd(0.01));
    await conservation("after bob's trade, close + withdraw");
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

  it("D1 gift (price 0, same path): alice mints a second NFT with $10 and gives it to eve (1 prompt each); eve withdraws and burns it", async () => {
    const r = await mintPositionFlow(deps(alice), { deposit: usd(10) });
    const held = (await listHeldPositions(ctx, alice.kp.publicKey)).find((h) => h.rec.equals(r.rec))!;
    const a0 = alice.prompts.length, e0 = eve.prompts.length, eveBal = await eve.balance();
    const offer = await createSaleOfferFlow(deps(alice), held, { to: eve.kp.publicKey, price: 0n });
    const view = await inspectOffer(ctx, offer.offer, eve.kp.publicKey);
    expect(view.ok).toBe(true); expect(view.price).toBe(0n);
    await acceptOfferFlow(deps(eve), offer.offer);
    expect(alice.prompts.length - a0).toBe(1); expect(eve.prompts.length - e0).toBe(1);
    expect(await eve.balance()).toBe(eveBal);
    expect(await listHeldPositions(ctx, alice.kp.publicKey)).toHaveLength(0);
    const eh = (await listHeldPositions(ctx, eve.kp.publicKey))[0];
    expect(eh.rec.equals(r.rec)).toBe(true);
    await withdrawFromPositionFlow(deps(eve), eh);
    expect((await eve.balance()) - eveBal).toBe(usd(10));
    await closePositionNftFlow(deps(eve), eh);
    expect(await s.conn.getAccountInfo(r.rec, "confirmed")).toBeNull();
    await conservation("after the gift round");
  });


  it("E1 council lean-custody-r3 exploit, on chain with the raw builders: a guarded Transfer of a position with an open leg still lands after the seller closes the leg and withdraws the freed margin; the app's inspectOffer blocks that exact offer BEFORE it is signed", async () => {
    const r = await mintPositionFlow(deps(alice), { deposit: usd(100) });
    const held = (await listHeldPositions(ctx, alice.kp.publicKey)).find((h) => h.rec.equals(r.rec))!;
    const mk = (await lean.getMarkets()).find((m) => m.symbol === "ETH")!;
    await openThroughNftFlow(deps(alice), held, { marketId: "ETH", side: "long", size: sizeForNotional(usd(60), mk.markPrice) });
    const st0 = await readPositionState(s.conn, program, held.rec);
    const acct0 = (await lean.getAccount(r.portfolio))!;
    expect(st0.legCount).toBe(1);
    // the seller's offer exactly as the council built it: a guard that is EXACT for the state the buyer sees (free capital, IM, 1 leg)
    const info = await lean.info(), destTok = Keypair.generate(), bh = await s.conn.getLatestBlockhash("confirmed");
    const tx = new Transaction({ feePayer: alice.kp.publicKey, blockhash: bh.blockhash, lastValidBlockHeight: bh.lastValidBlockHeight });
    tx.add(...planSaleInstructions(ctx, held, { seller: alice.kp.publicKey, buyer: eve.kp.publicKey, destTok: destTok.publicKey, guard: { minCapital: st0.capital, maxTotalIm: st0.totalIm, maxLegs: st0.legCount }, price: usd(10),
      quoteMint: info.quoteMint, quoteDecimals: 6, buyerQuoteTok: eve.tok, sellerQuoteTok: alice.tok, rentLamports: await s.conn.getMinimumBalanceForRentExemption(165) }));
    tx.partialSign(alice.kp, destTok);
    const offer = encodeOffer(tx, bh.lastValidBlockHeight);
    // the app: BLOCKED before anyone signs
    const v = await inspectOffer(ctx, offer, eve.kp.publicKey);
    expect(v.ok).toBe(false); expect(v.problems).toContain(OPEN_POSITION_SALE_BLOCKED);
    const e0 = eve.prompts.length;
    await expect(acceptOfferFlow(deps(eve), offer)).rejects.toThrow(/Not signing/);
    expect(eve.prompts.length).toBe(e0);
    // the exploit: the seller closes the leg and withdraws exactly the freed increment (capital back down to the guard's minCapital)
    await closeThroughNftFlow(deps(alice), held, { marketId: "ETH" });
    const capNow = (await lean.getAccount(r.portfolio))!.capital, freed = capNow - st0.capital;
    expect(freed).toBeGreaterThan(0n);
    await withdrawFromPositionFlow(deps(alice), held, freed);
    // a buyer who signs anyway (raw path, no app): the guarded Transfer LANDS, the buyer pays, and the margin the offer showed is gone
    const eveBal = await eve.balance(), aliceBal = await alice.balance();
    const raw = decodeOffer(offer).tx; raw.partialSign(eve.kp);
    const sig = await s.conn.sendRawTransaction(raw.serialize());
    await s.conn.confirmTransaction({ signature: sig, blockhash: raw.recentBlockhash!, lastValidBlockHeight: bh.lastValidBlockHeight }, "confirmed");
    const after = (await lean.getAccount(r.portfolio))!;
    note(`E1 EXPLOIT LANDED: offer showed equity ${acct0.equity} (free capital ${st0.capital}, 1 leg); seller withdrew freed margin ${freed}; buyer paid ${eveBal - (await eve.balance())} and got equity ${after.equity}`);
    expect(eveBal - (await eve.balance())).toBe(usd(10));
    expect((await alice.balance()) - aliceBal).toBe(usd(10));
    expect(after.owner.equals(deriveCustodyPda(program, r.rec)[0])).toBe(true);
    expect(after.equity).toBeLessThan(acct0.equity - freed + usd(1)); // the buyer's position lost the withdrawn margin
    expect(after.equity).toBeLessThan(acct0.equity - usd(1));
    expect((await listHeldPositions(ctx, eve.kp.publicKey)).some((h) => h.rec.equals(r.rec))).toBe(true);
  });
});

async function expectCode(p: Promise<unknown>): Promise<number | null> {
  try { await p; } catch (e: any) { return e?.code ?? null; }
  throw new Error("expected a refusal but the call succeeded");
}
