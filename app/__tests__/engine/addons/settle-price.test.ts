// @vitest-environment node
/** The wallet's own finish of an asked close: the market's price update goes along only when the market's price is too old for Core. The relay refuses an update (300) on a feed that the close could still use. */
import { expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";

const key = () => Keypair.generate().publicKey;
const h = vi.hoisted(() => ({ old: null as object | null, crank: { crank: true } as object | undefined }));
vi.mock("@/lib/engine/addons/views/rc", async (orig) => ({ ...(await orig<object>()), oldPrice: async () => h.old, feedProofOf: async () => ({ relayCfg: key(), feed: key(), ...(h.crank ? { crank: h.crank } : {}) }) }));
vi.mock("@/lib/engine/addons/seat/read", async (orig) => ({ ...(await orig<object>()), readSeat: async () => ({ address: key(), seat: { asked: true, portfolio: key(), keys: [] } }) }));
import { planSettleClose } from "@/lib/engine/addons/seat/plans";

const pool = { program: key(), cfg: key(), percolator: key(), dex: key(), market: key(), lpPortfolio: key(), rcPda: key() }, ctx = { conn: { getMultipleAccountsInfo: async () => [null, null] } } as never;
const plan = async () => (await planSettleClose({ ctx, pool: pool as never, wallet: key() })).instructions;

it("a young price: only the fill; an old one: the update first, then the fill; a public feed has no update of ours", async () => {
  h.old = null; let ixs = await plan(); expect(ixs).toHaveLength(1); expect(ixs[0]!.data[0]).toBe(16);
  h.old = { slots: 5_000n }; ixs = await plan(); expect(ixs).toHaveLength(2); expect(ixs[0]).toBe(h.crank); expect(ixs[1]!.data[0]).toBe(16);
  h.crank = undefined; expect(await plan()).toHaveLength(1);
});
