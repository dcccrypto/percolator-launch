// @vitest-environment node
/** A program's refusal never reaches a person as a name and a number alone. */
import { describe, expect, it } from "vitest";
import { friendlyRpcError } from "@/lib/engine/friendly-error";
import { refusalCode, refusalWords } from "@/lib/engine/refusal-words";
import { whyNot } from "@/lib/engine/addons/seat/words";

describe("refusals in plain words", () => {
  it("every shape in which the programs answer is read, with what it means and that nothing changed", () => {
    for (const [raw, code, word] of [
      ["claim: launcher.nothingAccrued (909)", 909, /nothing to claim yet/],
      ["core refused: oracleStale (106)", 106, /too old/],
      ["withdraw: 3GURoM8o… refused: custom 1311 (1311)", 1311, /price source/],
      ["take out: risk.oiLock (1029): kept back", 1029, /has to stay/],
    ] as const) { expect(refusalCode(raw)).toBe(code); const t = friendlyRpcError(new Error(raw)); expect(t).toMatch(word); expect(t).toMatch(new RegExp(`This step changed nothing\\. \\(${code}\\)$`)); expect(t).not.toMatch(/launcher|refused:|oiLock|custom/); }
  });
  it("what a flow has said in its own words, and a number nobody wrote words for, stay as they are", () => {
    for (const m of ["The price is too old. Try again. (106)", "Deposit of 429 (1029) USDC", "core refused: brandNew (999)", "Only the market's creator can enable trading"]) { expect(refusalWords(m)).toBeNull(); expect(friendlyRpcError(new Error(m))).toBe(m); }
  });
  it("an order's refusal uses the words of the ticket, for all codes it has words for", () => {
    expect(whyNot(new Error("finish the close: risk.badTick (1031)"))).toMatch(/liquidity cannot take this order/);
    expect(whyNot(new Error("order: Core refused: price band (130)"))).toMatch(/has just jumped/);
    expect(whyNot(new Error("order: risk.notHit (1054)"))).toMatch(/not been reached/);
    expect(whyNot(new Error("finish the close: risk.notYet (1052)"))).toMatch(/Not yet/);
    expect(whyNot(new Error("claim: launcher.nothingAccrued (909)"))).toMatch(/nothing to claim/);
  });
});
