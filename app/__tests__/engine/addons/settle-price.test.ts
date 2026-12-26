// @vitest-environment node
/** The wallet's own finish of an asked close: only on a price that can fill it, and the market's price update goes along only when the market's price is too old for Core. The relay refuses an update (300) on a feed that the close could still use. */
import { expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";

const key = () => Keypair.generate().publicKey;
const h = vi.hoisted(() => ({ old: null as object | null, crank: { crank: true } as object | undefined }));
vi.mock("@/lib/engine/addons/views/rc", async (orig) => ({ ...(await orig<object>()), oldPrice: async () => h.old, feedProofOf: async () => ({ relayCfg: key(), feed: key(), ...(h.crank ? { crank: h.crank } : {}) }) }));
vi.mock("@/lib/engine/addons/seat/read", async (orig) => ({ ...(await orig<object>()), readSeat: async () => ({ address: key(), seat: { asked: true, forced: false, askSlot: 1_000n, ownSlot: 1_000n, askQty: 1n, portfolio: key(), keys: [] } }) }));
import { companions } from "@percolator/lean";
import { planSettleClose } from "@/lib/engine/addons/seat/plans";
import { NO_NEW_PRICE } from "@/lib/engine/addons/seat/words";


const pool = { program: key(), cfg: key(), percolator: key(), dex: key(), market: key(), lpPortfolio: key(), rcPda: key() }, feedAt = { slot: null as bigint | null };
const feed = () => { const b = Buffer.alloc(companions.pushFeed.FEED_SIZE); b.writeUInt32LE(0x32524650, 0); b.writeUInt32LE(0x41444650, 32); b.writeBigUInt64LE(feedAt.slot!, 24); return { data: b }; };
const ctx = { conn: { getMultipleAccountsInfoAndContext: async () => ({ context: { slot: 1_100 }, value: [null, null, feedAt.slot === null ? null : feed()] }) } } as never;
const plan = async () => (await planSettleClose({ ctx, pool: pool as never, wallet: key() })).instructions;

it("a young price: only the fill; an old one: the update first, then the fill; a public feed has no update of ours", async () => {
  h.old = null; let ixs = await plan(); expect(ixs).toHaveLength(1); expect(ixs[0]!.data[0]).toBe(16);
  h.old = { slots: 5_000n }; ixs = await plan(); expect(ixs).toHaveLength(2); expect(ixs[0]).toBe(h.crank); expect(ixs[1]!.data[0]).toBe(16);
  h.crank = undefined; expect(await plan()).toHaveLength(1);
});
it("no price that can fill it: nothing is sent, in plain words. The program takes one from 15 slots after the ask on, at most 60 slots old", async () => {
  h.crank = { crank: true }; h.old = null; expect(companions.pushFeed.parseFeed(((feedAt.slot = 7n), feed()).data).publishSlot).toBe(7n);
  for (const slot of [900n, 1_014n, 1_039n]) { feedAt.slot = slot; await expect(plan()).rejects.toThrow(NO_NEW_PRICE); }
  for (const slot of [1_040n, 1_100n]) { feedAt.slot = slot; expect(await plan()).toHaveLength(1); }
  feedAt.slot = null;
});
