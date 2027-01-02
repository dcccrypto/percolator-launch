// @vitest-environment node
/** fa-4 (final review A, 26 Dec): an ended market with somebody broke in it pays a part of a gain, and that is said. The amounts themselves: fa-4-crowd.it.test.ts */
import { expect, it } from "vitest";
import { cutText, leftText } from "@/lib/engine/addons/seat/words";
it("less than the gain: how much is missing and why, whether it goes to the wallet or into the account first", () => {
  expect(leftText({ cut: 36_600_000n, amount: 120_000_000n })).toBe("$120.00 went to your wallet. It is $36.60 less than you had won: others lost more than they had.");
  expect(leftText({ cut: 36_600_000n, claims: true })).toBe("Your gain is in your account here now. It is $36.60 less than you had won: others lost more than they had. Press Send to wallet once more.");
});
it("all of it, or only the last atoms of rounding: nothing is said about it", () => { for (const cut of [undefined, 0n, 9_999n]) { expect(cutText(cut)).toBe(""); expect(leftText({ cut, claims: true })).toBe("Your gain is in your account here now. Press Send to wallet once more."); } expect(leftText({ amount: 120_000_000n })).toBe("$120.00 went to your wallet."); });
