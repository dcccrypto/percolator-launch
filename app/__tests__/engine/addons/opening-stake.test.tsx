// @vitest-environment node
/** What a creator started a market with stays in its insurance fund while the market runs: the rule itself. What the pages show of it is in stake-stays.test.tsx. */
import { describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import { companions } from "@percolator/lean";

const h = vi.hoisted(() => ({ stake: null as unknown, asked: [] as bigint[], core: {} as object }));
vi.mock("@percolator/lean", async (orig) => ({ ...(await orig<object>()), parseMarket: () => ({ status: 0, oiLong: 1n, oiShort: 1n, rawBasisLong: 1n, rawBasisShort: 1n, activeLegs: 1n, lastOracleSlot: 1_000n, ...h.core }),
  readStake: async () => ({ stake: h.stake }), poolRequestIxs: async (_c: unknown, _k: unknown, a: { shares?: bigint }) => { h.asked.push(a.shares!); return []; } }));
vi.mock("@/lib/engine/indexer-url", () => ({ indexerUrl: () => "https://history.test" }));
import { askProblem, freeWorth, planBufferAsk } from "@/lib/engine/addons/buffer";
import { holdOf, staysHelp, keptOf, openingAmount, readHold, readOpening, readStand } from "@/lib/engine/addons/views/opening-stake";

const key = () => Keypair.generate().publicKey, wallet = key(), market = key(), U = 1_000_000n, M = market.toBase58(), W = wallet.toBase58();
const paid = (amount: bigint, slot: number, o: object = {}) => ({ amount: `${amount}`, slot, actor: W, slab_address: M, ...o });
const none = { oiLong: 0n, oiShort: 0n, rawBasisLong: 0n, rawBasisShort: 0n, activeLegs: 0n }, open = { oiLong: 3n, oiShort: 3n, rawBasisLong: 3n, rawBasisShort: 3n, activeLegs: 2n };
const at = (o: object) => ({ status: 0, lastOracleSlot: 1_000n, ...open, ...o });
const DAY = 100_000_000n;

describe("when the rule holds", () => {
  it("while the market runs: with or without positions, and without a price while somebody holds one", () => {
    for (const m of [at({}), at(none)]) expect(holdOf(true, m, 1_010n)).toBe("runs");
    expect(holdOf(true, at({}), DAY)).toBe("runs");
    for (const one of Object.keys(open)) expect(holdOf(true, at({ ...none, [one]: 1n }), DAY)).toBe("runs"); // any one trace of a position
  });
  it("after it ended, while positions are open; never once it is settled", () => {
    expect(holdOf(true, at({ status: 1 }), 1_010n)).toBe("ending"); expect(holdOf(true, at({ status: 1, ...none }), 1_010n)).toBe(false);
    expect(holdOf(true, at({ status: 2 }), 1_010n)).toBe(false); expect(holdOf(true, at({ status: 3 }), 1_010n)).toBe(false);
  });
  it("not without a price for a day and without a position; not of somebody else's or a never opened market; not of one that is gone", () => {
    expect(holdOf(true, at(none), DAY)).toBe(false); expect(holdOf(false, at({}), 1_010n)).toBe(false); expect(holdOf(true, null, 1_010n)).toBe(false);
  });
  const RISK = key(), CORE = key(), SETTINGS = Buffer.concat([Buffer.from("PLRC"), Buffer.alloc(468)]), ctx = (made: PublicKey | null, account: PublicKey | null = CORE, data: Buffer = SETTINGS) => ({ lean: { deployment: { programs: { percolator: CORE } } }, dep: { risk: { program: RISK } }, conn: {
    getSlot: async () => 1_010, getMultipleAccountsInfo: async ([settings, a]: PublicKey[]) => [settings!.equals(companions.riskController.deriveRiskCfg(RISK, a!, wallet)[0]) && made ? { owner: made, data } : null, account ? { owner: account, data: Buffer.alloc(1) } : null],
  } }) as never;
  it("is read from the settings at the address of this market and this wallet, owned by their program, and from the market owned by the Core", async () => {
    expect(await readHold(ctx(RISK), market, wallet)).toBe("runs");
    expect(await readHold(ctx(RISK), market, key())).toBe(false); // another wallet's address holds nothing
    expect(await readHold(ctx(key()), market, wallet)).toBe(false); // lamports sent to the address are no settings
    expect(await readHold(ctx(RISK, key()), market, wallet)).toBe(false); expect(await readHold(ctx(RISK, null), market, wallet)).toBe(false);
    for (const blank of [Buffer.alloc(472), Buffer.alloc(0)]) expect(await readHold(ctx(RISK, CORE, blank), market, wallet)).toBe(false); // prepared by anybody, without the wallet: not its settings
    expect(await readHold({ dep: {} } as never, market, wallet)).toBe(false); // a deployment without that program has no such market
  });
  it("a vault's lock whose end has come: nobody opens there again, so the market's run is over for this rule", async () => {
    const END = 2_000_000_000n, locked = (end: bigint) => { const b = Buffer.from(SETTINGS); b[6] = 0x80; b.writeBigUInt64LE(end, 200); b.writeBigUInt64LE(0x31765f4b434f4c50n, 216); b.writeBigUInt64LE(0xd3a97c1e5b60f284n, 224); return b; };
    const clock = Buffer.alloc(40);
    const at = (now: bigint, end = END) => {
      clock.writeBigInt64LE(now, 32);
      const c = ctx(RISK, CORE, locked(end)) as unknown as { conn: { getMultipleAccountsInfo: (k: PublicKey[]) => Promise<unknown[]> } }, was = c.conn.getMultipleAccountsInfo;
      c.conn.getMultipleAccountsInfo = async (k) => [...(await was(k)).slice(0, 2), ...(k[2]?.equals(SYSVAR_CLOCK_PUBKEY) ? [{ data: Buffer.from(clock) }] : [])];
      return readStand(c as never, market, wallet);
    };
    try {
      h.core = none;
      expect(await at(END - 1n)).toEqual({ hold: "runs", later: false, notice: true });
      expect(await at(END)).toEqual({ hold: false, later: false, notice: true });
      expect(await at(END, 0xffffffffffffffffn)).toEqual({ hold: "runs", later: false, notice: true }); // no notice given
      h.core = {};
      expect(await at(END)).toEqual({ hold: "ending", later: false, notice: true }); // somebody still holds a position
    } finally { h.core = {}; }
  });
  it("the public notice is named only where the pool has the program's lock", async () => {
    expect(await readStand(ctx(RISK), market, wallet)).toMatchObject({ notice: false }); // settings of a pool made before the lock
    expect(staysHelp(false)).not.toContain("notice"); expect(staysHelp(false)).toContain("After a day without a price it can be asked back too");
    expect(staysHelp(true)).toContain("After a day without a price, or 7 days after your public notice, it can be asked back too");
  });
  it("a read that fails is a failure, not a no", async () => {
    const c = ctx(RISK) as unknown as { conn: { getSlot: () => Promise<number> } }; c.conn.getSlot = async () => { throw new Error("429"); };
    await expect(readHold(c as never, market, wallet)).rejects.toThrow("429");
  });
});

describe("what was put in at the start", () => {
  it("is the creator's first deposit in this market, less what the first deposit of a fund leaves behind", () => {
    expect(openingAmount([paid(50n * U, 9), paid(200n * U, 5), paid(70n * U, 7)], M, W)).toBe(200n * U - 1_000n);
    expect(openingAmount([paid(50n * U, 5, { ix_index: 3 }), paid(200n * U, 5, { ix_index: 1 })], M, W)).toBe(200n * U - 1_000n);
    expect(openingAmount([paid(900n * U, 1, { actor: "x" }), paid(900n * U, 1, { slab_address: "y" }), paid(200n * U, 5)], M, W)).toBe(200n * U - 1_000n);
  });
  it("tells a history without a deposit of theirs from one that does not say", () => {
    expect(openingAmount([], M, W)).toBe("none"); expect(openingAmount([paid(900n * U, 1, { actor: "x" })], M, W)).toBe("none");
    expect(openingAmount([paid(200n * U, 5), { actor: W, slab_address: M, slot: null, amount: "1" }], M, W)).toBeNull();
    expect(openingAmount(Array.from({ length: 1000 }, (_, i) => paid(1n * U, i)), M, W)).toBeNull();
  });
  it("an answer that is not a list, or no answer, is an error", async () => {
    await expect(readOpening(M, W, (async () => new Response("", { status: 500 })) as never)).rejects.toThrow("500");
    await expect(readOpening(M, W, (async () => new Response("{}")) as never)).rejects.toThrow("not a list");
  });
});

/** a receipt of `shares` in a fund of `total` shares worth `money` */
const receipt = (shares: bigint, total: bigint, money: bigint, address = key()) => ({ address, receipt: { shares }, pool: { market, money, cash: money, slot: 1_000n, withdrawDelaySlots: 150n, cooldownSlots: 0n, pool: { totalShares: total } }, worth: (shares * money) / total, cooldownUntil: 0n, request: null }) as never;
let seed = 1231n;
const random = (below: bigint) => { seed = (seed * 6_364_136_223_846_793_005n + 1_442_695_040_888_963_407n) % (1n << 64n); return (seed >> 16n) % below; };

describe("how much stays in", () => {
  it("as much money as was put in at the start, all of the stake when it is worth less, all of it when the start is not known", () => {
    const one = (worth: bigint, asked = 0n) => [{ worth, asked }];
    expect(keptOf(one(300n), 200n)).toEqual([200n]); expect(keptOf(one(150n), 200n)).toEqual([150n]); expect(keptOf(one(300n), null)).toEqual([300n]); expect(keptOf(one(300n), 0n)).toEqual([0n]);
  });
  it("two receipts: each may give what is above the start, both together no more, and the order of reading changes nothing", () => {
    const a = { worth: 200n, asked: 0n }, b = { worth: 50n, asked: 0n };
    expect(keptOf([a, b], 200n)).toEqual([150n, 0n]); expect(keptOf([b, a], 200n)).toEqual([0n, 150n]);
    expect(keptOf([{ ...a, asked: 50n }, b], 200n)).toEqual([150n, 50n]); // a has asked for the whole top-up: b keeps all
  });
  it("random stakes: what is asked for never reaches into the money that stays, at the price of the press", async () => {
    let asked = 0; const c = { lean: { deployment: { programs: { percolator: key(), insuranceModule: key() }, dex: key() } } } as never, address = key();
    for (let i = 0; i < 2_000; i++) {
      const total = 2_000n + random(10n ** 12n), money = 1n + random(10n ** 13n), shares = 1n + random(total), s = receipt(shares, total, money, address) as unknown as { address: PublicKey; receipt: { shares: bigint }; worth: bigint };
      const keep = 1n + random(s.worth + 2n), amount = 1n + random(s.worth + 1n); h.stake = s; h.asked = [];
      try { await planBufferAsk(c, { receipt: s.address, owner: wallet, amount, shown: s.worth, had: shares, keep }); } catch { continue; }
      const out = h.asked[0]!; asked++;
      expect(out).toBeGreaterThanOrEqual(0n);
      if (out > 0n) expect(((shares - out) * money) / total).toBeGreaterThanOrEqual(keep);
      expect((out * money) / total).toBeLessThanOrEqual(freeWorth(s as never, keep));
    }
    expect(asked).toBeGreaterThan(250);
  }, 60_000);
  it("no amount above what is above the money that stays passes", () => {
    const s = receipt(300n * U, 300n * U, 300n * U), keep = 200n * U;
    expect(askProblem(s, 100n * U, keep)).toBeNull(); expect(askProblem(s, 100n * U + 1n, keep)).toBe("You can withdraw up to $100.00. The rest stays in."); expect(askProblem(s, 100n * U + 1n)).toBeNull();
  });
});
