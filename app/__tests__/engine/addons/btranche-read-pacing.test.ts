/** Public journey 22 Dec: all 8 buffer cards came back "could not be read" (429 burst) and stayed so for 3 min. Reads are capped and retried fast. */
import { describe, it, expect } from "vitest";
import { PublicKey, Keypair } from "@solana/web3.js";
import { mapLimit, READ_CONCURRENCY, readCards, isUnreadCard, type BtCard, type BtReads } from "@/lib/engine/addons/btranche/tranche";
import { bufferPollMs, PENDING_EXIT_POLL_MS } from "@/hooks/lean/addons/useBufferTranches";

const card = (over: Partial<BtCard>): BtCard => ({ view: null, quote: null, problems: [], receipts: [], ...over } as unknown as BtCard);

describe("buffer read pacing", () => {
  it("reads again in 10 s while a card could not be read, for visitors and wallets", () => {
    const unread = [card({ problems: ["could not be verified: 429 Too Many Requests"] })];
    expect(bufferPollMs(unread, false, 60_000)).toBe(PENDING_EXIT_POLL_MS);
    expect(bufferPollMs(unread, true, 60_000)).toBe(PENDING_EXIT_POLL_MS);
  });
  it("keeps the slow poll for cards that were read and refused", () => {
    const refused = [card({ problems: ["cfg version 6 != 7: ..."] })];
    expect(bufferPollMs(refused, true, 60_000)).toBe(60_000);
    expect(bufferPollMs(refused, false, 60_000)).toBe(120_000);
  });
  it("caps reads in flight and keeps input order", async () => {
    let live = 0, peak = 0;
    const out = await mapLimit([5, 1, 4, 2, 3, 0, 6, 7], READ_CONCURRENCY, async (ms) => {
      live++; peak = Math.max(peak, live);
      await new Promise((r) => setTimeout(r, ms));
      live--; return ms * 10;
    });
    expect(peak).toBeLessThanOrEqual(READ_CONCURRENCY);
    expect(out).toEqual([50, 10, 40, 20, 30, 0, 60, 70]);
  });
  it("reads again in 10 s before the first list arrived (first read failed)", () => {
    expect(bufferPollMs(undefined, true, 60_000)).toBe(PENDING_EXIT_POLL_MS);
    expect(bufferPollMs(undefined, false, 60_000)).toBe(PENDING_EXIT_POLL_MS);
  });
  it("a failed scan of the wallet's deposits makes that card unread, not the whole list fail and not 'no deposits'", async () => {
    const k = () => Keypair.generate().publicKey;
    const dex = k(), mint = k(), cfgA = k(), cfgB = k(), owner = k();
    let scans = 0;
    const conn = {
      getProgramAccounts: async (_p: PublicKey, o: { dataSlice?: unknown }) => {
        if (o.dataSlice) return [{ pubkey: cfgA }, { pubkey: cfgB }]; // listCfgs
        scans++; if (scans === 1) throw new Error("429 Too Many Requests"); return []; // receipts: first scan rate limited
      },
    };
    const ctx = { conn, dep: { bufferTranche: { program: k() }, launcher: { program: k() } }, lean: { deployment: { programs: { percolator: k(), insuranceModule: k() }, dex, quoteMint: mint } } };
    const reads: BtReads = { verify: async () => [], read: async () => ({ cfg: { dex, mint }, decimals: 6 }) as never, quote: () => ({}) as never };
    const cards = await readCards(ctx as never, owner, reads);
    expect(cards).toHaveLength(2);
    expect(cards.filter(isUnreadCard)).toHaveLength(1);
    const bad = cards.find(isUnreadCard)!;
    expect(bad.view).toBeNull();
    expect(bad.problems[0]).toMatch(/^could not be read: your deposits/);
    expect(cards.find((c) => !isUnreadCard(c))!.view).not.toBeNull();
  });
});
