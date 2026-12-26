// @vitest-environment node
/** Review of 26 Dec, round 2, finding 5: a market hidden from the list whose seat could not be read. The list of seats elsewhere (ClosedSeats, my-money.ts readLeft `short`) then has to know that the page's list is short: else it takes the market for one that nobody else is shown, and offers its end without the day of waiting. */
import { expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { listPartial, visibleItems, type MarketItem } from "@/lib/engine/addons/views/read";

const me = Keypair.generate().publicKey, item = (o: object) => ({ address: Keypair.generate().publicKey, unlisted: true, trading: undefined, position: null, bySeat: true, ...o }) as unknown as MarketItem;
it("a hidden market whose seat could not be read makes the list a short one", () => { const l = visibleItems([item({ walletUnknown: true })], me); expect(l).toHaveLength(0); expect(listPartial(l)).toBe(true); });
it("one that was read and holds nothing of theirs does not", () => { const l = visibleItems([item({ seat: null })], me); expect(l).toHaveLength(0); expect(listPartial(l)).toBe(false); });
