/**
 * ux-1209 F2 (app side) + council ux1209-4038 r1 #2: a step the pre-send simulation refused was not sent, so the copy
 * must not say "It may still have gone through"; "nothing was sent and no SOL was spent" only on the first step (later
 * steps follow transactions that already landed), never over the app's own step message, and never for
 * "already been processed".
 */
import { describe, it, expect } from "vitest";
import { parseMarketCreationError } from "@/lib/parseMarketError";
import { LEV_GUARD_INIT_FAILED } from "@/lib/v22/lev-guard";

const SIM = 'Transaction simulation failed: {"InstructionError":[5,"InvalidInstructionData"]} Program log: Create Program log: Initialize the associated token account Program 5NGgnU2j315Ci2tso8VJDEthaVExuiKG3tn4xnur28xe failed: invalid instruction data';
const SIM_OTHER = 'Transaction simulation failed: {"InstructionError":[0,"InvalidAccountData"]}';

describe("parseMarketCreationError: simulation refusals", () => {
  it("first step: nothing was sent and no SOL was spent, never 'may still have gone through'", () => {
    const m = parseMarketCreationError(new Error(SIM), { step: "create-market", stepLabel: "Creating the market" });
    expect(m).toMatch(/^Creating the market failed: /);
    expect(m).toMatch(/nothing was sent and no SOL was spent/i);
    expect(m).not.toMatch(/may still have gone through/i);
    expect(m).not.toMatch(/InstructionError|Program log|\{/);
  });
  it("layout mismatch: ours, deterministic (no 'try again later'), no network name hardcoded", () => {
    const m = parseMarketCreationError(new Error(SIM), { step: "create-market", stepLabel: "Creating the market" });
    expect(m).toMatch(/not something you did/i);
    expect(m).toMatch(/refused the same way until we bring the app and the program back in line/);
    expect(m).not.toMatch(/try again later|devnet|Click Retry/i);
  });
  it("a later step does not claim that nothing was sent", () => {
    const m = parseMarketCreationError(new Error(SIM_OTHER), { step: "funding", stepLabel: "Funding liquidity" });
    expect(m).toMatch(/this transaction, so it was not sent/);
    expect(m).toMatch(/Anything that went through before it stays in place/);
    expect(m).not.toMatch(/nothing was sent|no SOL was spent/i);
    expect(m).toMatch(/Press Continue/);
  });
  it("keeps the app's own lev-guard message (the market WAS created)", () => {
    const m = parseMarketCreationError(new Error(`${LEV_GUARD_INIT_FAILED} (${SIM_OTHER})`), { step: "stake-pool", stepLabel: "Step 6 (Creating stake pool)" });
    expect(m).toContain("The market was created");
    expect(m).not.toMatch(/no SOL was spent/);
  });
  it("council r2 B: with no create-wizard context (close market) it never claims nothing was sent, and offers no Continue", () => {
    const m = parseMarketCreationError(new Error(SIM_OTHER));
    expect(m).not.toMatch(/nothing was sent|no SOL was spent|Continue/i);
  });
  it("council r2 H: the lev-guard message survives an inner Custom code", () => {
    const m = parseMarketCreationError(new Error(`${LEV_GUARD_INIT_FAILED} (Transaction simulation failed: {"InstructionError":[1,{"Custom":21}]})`), { step: "stake-pool", stepLabel: "Step 6" });
    expect(m).toContain("The market was created");
  });
  it("'already been processed' is not a pre-send refusal", () => {
    const m = parseMarketCreationError(new Error("Simulation failed. Message: Transaction simulation failed: This transaction has already been processed."), { step: "create-market" });
    expect(m).not.toMatch(/nothing was sent/);
  });
  it("keeps the existing wallet-rejection copy", () => {
    expect(parseMarketCreationError(new Error("User rejected the request."))).toMatch(/you rejected the signing request/);
  });
});
