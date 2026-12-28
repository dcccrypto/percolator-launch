// @vitest-environment node
/** What is said after "finish the close" and after a withdrawal: a part is not "closed", and a pool without money is not the trader's margin. */
import { expect, it } from "vitest";
import { CALLED_OFF, PAST_LIMIT, NOT_SEEN, NO_ROOM, TOO_FAR, PART_CLOSED, PART_ONLY, STILL_ASKED, closeSaid, codeText, leftText, whyNotFilled } from "@/lib/engine/addons/seat/words";

it("a close: all of it, a part, nothing; long and short alike", () => {
  for (const s of [1n, -1n]) {
    expect(closeSaid(5n * s, { held: 0n, asked: false })).toEqual({ bad: false, text: "Closed." });
    expect(closeSaid(5n * s, { held: 2n * s, asked: true })).toEqual({ bad: false, text: PART_CLOSED }); expect(closeSaid(5n * s, { held: 2n * s, asked: false })).toEqual({ bad: true, text: PART_ONLY });
    expect(closeSaid(5n * s, { held: 5n * s, asked: true })).toEqual({ bad: true, text: STILL_ASKED }); expect(closeSaid(5n * s, { held: 5n * s, asked: false })).toEqual({ bad: true, text: PAST_LIMIT });
    expect(closeSaid(undefined, { held: 5n * s, asked: false })).toEqual({ bad: true, text: PAST_LIMIT });
  }
  expect(closeSaid(5n, null)).toEqual({ bad: false, text: NOT_SEEN });
});
it("only the pool had asked and the close ended without a fill: the market called it off, and no price is blamed", () => {
  for (const s of [1n, -1n]) {
    expect(closeSaid(5n * s, { held: 5n * s, asked: false }, true)).toEqual({ bad: false, text: CALLED_OFF }); expect(closeSaid(5n * s, { held: 5n * s, asked: true }, true)).toEqual({ bad: true, text: STILL_ASKED });
    expect(closeSaid(5n * s, { held: 2n * s, asked: false }, true)).toEqual({ bad: true, text: PART_ONLY }); expect(closeSaid(5n * s, { held: 0n, asked: false }, true)).toEqual({ bad: false, text: "Closed." });
  }
  expect(closeSaid(5n, null, true)).toEqual({ bad: false, text: NOT_SEEN });
});
it("a refused close: Core's margin codes are the pool's there, every other code keeps its words", () => {
  for (const c of [107, 108]) expect(whyNotFilled(new Error(`finish the close: core.margin (${c})`))).toBe(NO_ROOM);
  expect(whyNotFilled(new Error("finish the close: risk.notYet (1052)"))).toBe(codeText(1052));
  expect(whyNotFilled(new Error("finish the close: risk.notYet (1052)"), true)).toBe(TOO_FAR); expect(whyNotFilled(new Error("finish the close: core.margin (107)"), true)).toBe(NO_ROOM);
});
it("a withdrawal: what went out, and whether to press again", () => {
  expect(leftText({ amount: 5_000_000n })).toBe("$5.00 went to your wallet."); expect(leftText({ amount: 9_999n })).toBe("Less than a cent went to your wallet."); expect(leftText({ claims: true })).toMatch(/Press Send to wallet once more\.$/); expect(leftText({})).toBe("Your account here is closed, and what it held in SOL is back in your wallet."); expect(leftText({ more: true, amount: 0n })).toMatch(/^The market still owes you a gain/); expect(leftText({ more: true, amount: 5_000_000n })).toMatch(/^\$5\.00 went to your wallet\. The market still owes you a gain.*Press Send to wallet once more\.$/);
});
