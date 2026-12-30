/**
 * uiwalk-words-0126 #1: every program error a person can meet says what happened, whether money moved and what to do, with no raw code.
 * The list of codes comes from the SDK's own tables, so a new code without a sentence fails here.
 */
import { describe, expect, it } from "vitest";
import { ADAPTER_ERRORS, COMPANION_ERROR_BANDS, INS_MODULE_ERRORS, LEAN_ERRORS } from "@percolator/lean";
import { friendlyRpcError, UNCONFIRMED_TEXT } from "@/lib/engine/friendly-error";
import { PROGRAM_SENTENCES, UNKNOWN_REFUSAL } from "@/lib/engine/program-errors";
import { codeText, noText, whyNot } from "@/lib/engine/addons/seat/words";
import { REFUSALS, refusalText } from "@/lib/engine/addons/views/lp-withdraw";

const numbered = (program: string, t: Readonly<Record<number, string>>) => Object.entries(t).map(([code, name]) => ({ program, code: Number(code), name }));
const companion = (program: keyof typeof COMPANION_ERROR_BANDS) => Object.entries(COMPANION_ERROR_BANDS[program].names).map(([name, code]) => ({ program: program as string, code: code as number, name }));
const CODES = [
  ...numbered("core", LEAN_ERRORS), ...numbered("adapter", ADAPTER_ERRORS), ...numbered("insurance", INS_MODULE_ERRORS),
  ...companion("launcher"), ...companion("feedRelay"), ...companion("pushFeed"), ...companion("riskController"),
];
/** the three shapes a program's refusal reaches the screen in */
const shapes = (c: (typeof CODES)[number]) => [
  `order: ${c.program}.${c.name} (${c.code})`,
  `buy: ${c.program} refused: ${c.name} (${c.code}): some help for developers`,
  `Transaction simulation failed: Error processing Instruction 1: custom program error: 0x${c.code.toString(16)}`,
];
const MONEY = /No money moved\.|Nothing (happened|moved|was sent|was withdrawn)/;
function plain(text: string, c: (typeof CODES)[number]) {
  const at = `${c.program} ${c.code} ${c.name}: ${text}`;
  expect(text, at).toMatch(MONEY);
  expect(text, at).not.toMatch(/\(\d+\)|0x[0-9a-f]+|custom program|refused:|_|\w\.\w+[A-Z]/);
  expect(text, at).not.toContain(String(c.code));
  if (c.name.length > 5 && /[A-Z]/.test(c.name)) expect(text, at).not.toContain(c.name);
  // what happened, about the money, what to do
  expect(text.split(/(?<=[.:]) /).length, at).toBeGreaterThanOrEqual(2);
}

describe("program errors in plain words", () => {
  it("covers every code of the six programs and the price adapter", () => {
    expect(CODES.length).toBeGreaterThan(150);
    for (const c of CODES) expect(PROGRAM_SENTENCES[c.code], `${c.program} ${c.code} ${c.name}`).toBeDefined();
    // and every number inside a companion's range, named or not
    for (const b of Object.values(COMPANION_ERROR_BANDS)) for (const [lo, hi] of b.ranges) for (let n = lo; n <= hi; n++) expect(PROGRAM_SENTENCES[n], String(n)).toBeDefined();
  });
  it("no two programs share a number, so the number alone picks the sentence", () => {
    const seen = new Map<number, string>();
    for (const c of CODES) { expect(seen.get(c.code) ?? c.program, String(c.code)).toBe(c.program); seen.set(c.code, c.program); }
  });
  it("on every screen: sentence, money, next step, no code", () => {
    for (const c of CODES) for (const m of shapes(c)) {
      for (const text of [friendlyRpcError(new Error(m)), whyNot(new Error(m))]) {
        plain(text, c);
        expect(text).not.toBe(UNKNOWN_REFUSAL);
      }
      plain(codeText(c.code), c);
    }
  });
  it("the walk's three lines", () => {
    expect(whyNot(new Error("finish the close: risk.badTick (1031)"))).toMatch(/vault cannot take this order.*Nothing happened/);
    expect(whyNot(new Error("order: Core refused: price band (130)"))).toMatch(/price has just jumped.*Nothing happened/);
    expect(friendlyRpcError(new Error("launcher.nothingAccrued (909)"))).toBe("There are no earnings to claim yet. No money moved. Come back after more trading.");
  });
  it("a feed that was stopped by hand has no price for now: nobody is told to pick another token (#4239, round 9)", () => {
    expect(friendlyRpcError(new Error("open the market: relay.badSource (973)"))).toBe("The price source has no price right now that this market can use. No money moved. Try again later.");
  });
  it("a number none of the programs has still shows no code", () => {
    for (const m of ["token refused: custom 17 (17)", "x: custom program error: 0x1900", '{"InstructionError":[2,{"Custom":6001}]}']) expect(friendlyRpcError(new Error(m))).toBe(UNKNOWN_REFUSAL);
  });
  it("a send that may still land is never told that no money moved", () => {
    const t = friendlyRpcError(new Error("Confirmation timeout (90s) — tx may still land. custom program error: 0x6a"));
    expect(t).toBe(UNCONFIRMED_TEXT);
    for (const f of [friendlyRpcError, whyNot]) expect(f(new Error("did not say whether it went: core.oracleStale (106)"))).not.toMatch(MONEY);
  });
  it("the set-up refusal keeps the sentence that says which setting", () => {
    const t = friendlyRpcError(new Error("set up: the risk controller's settings were refused: the spread must be at least twice the market's trading fee (1023)"));
    expect(t).toMatch(/^The risk controller's settings were refused: the spread.*No money moved\./);
    expect(t).not.toContain("(1023)");
  });
  it("ordinary messages with numbers stay as they are", () => {
    for (const m of ["Deposit of 429 USDC exceeds the cap", "Order (500 USDC) too large", "Only 100 (5) left", "Something broke (999)"]) expect(friendlyRpcError(new Error(m))).toBe(m);
  });
  it("the price servers' and the withdrawal's own words say it too", () => {
    for (const w of ["form", "seat", "pool", "old", "over", "long", "number", "key", "asked", "far", "worst", "busy", "small", "price", "twice", "flat", "paused", "spoil", "anything else"]) expect(noText(w), w).toMatch(/Nothing happened|did nothing|No money moved/);
    for (const c of Object.keys(REFUSALS).map(Number)) { expect(refusalText(c)).toContain("Nothing was withdrawn."); expect(refusalText(c)).not.toMatch(/\(\d+\)/); }
  });
});
