// @vitest-environment node
/** live-test-1225, desk-1, 2, 4 and phone-2 on real devnet: the creator of a market waited about 80 s on "SETTING UP" while it could be traded after 10 */
import { describe, expect, it } from "vitest"; import { Keypair } from "@solana/web3.js"; import { notReady } from "@/lib/engine/addons/launcher/just-launched"; import type { MarketItem } from "@/lib/engine/addons/views/read";
const me = Keypair.generate().publicKey, m = Keypair.generate().publicKey, item = (o: object = {}) => ({ address: m, creator: me, markPrice: 5n, limits: {}, ...o }) as unknown as MarketItem;
describe("ask again soon after a launch", () => {
  it("while the market is not listed", () => expect(notReady([], [item()], me)).toBe(true));
  it("while it has no price or no limits", () => { expect(notReady([item({ markPrice: 0n })], [item()], me)).toBe(true); expect(notReady([item({ limits: null })], [item()], me)).toBe(true); });
  it("not once it can be traded, not for others, not without a wallet", () => { expect(notReady([item()], [item()], me)).toBe(false); expect(notReady([], [item()], Keypair.generate().publicKey)).toBe(false); expect(notReady([], [item()], null)).toBe(false); expect(notReady([], [], me)).toBe(false); });
});
