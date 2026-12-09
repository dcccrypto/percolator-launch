/**
 * ux-1209 F2 (app side): the devnet launch was refused by the pre-send simulation (InvalidInstructionData) and the
 * wizard said "Something went wrong. It may still have gone through…". A simulation refusal sends nothing: say so.
 */
import { describe, it, expect } from "vitest";
import { parseMarketCreationError } from "@/lib/parseMarketError";

const SIM = 'Transaction simulation failed: {"InstructionError":[5,"InvalidInstructionData"]} Program log: Create Program log: Initialize the associated token account Program 5NGgnU2j315Ci2tso8VJDEthaVExuiKG3tn4xnur28xe failed: invalid instruction data';

describe("parseMarketCreationError: simulation refusals (F2)", () => {
  it("says nothing was sent and no SOL was spent, never 'may still have gone through'", () => {
    const m = parseMarketCreationError(new Error(SIM), { step: "create", stepLabel: "Creating the market" } as never);
    expect(m).toMatch(/^Creating the market failed: /);
    expect(m).toMatch(/nothing was sent/i);
    expect(m).toMatch(/no SOL was spent/i);
    expect(m).not.toMatch(/may still have gone through/i);
    expect(m).not.toMatch(/InstructionError|Program log|\{/);
  });
  it("names an app/program mismatch as ours, not the creator's", () => {
    const m = parseMarketCreationError(new Error(SIM));
    expect(m).toMatch(/not something you did/i);
  });
  it("keeps the existing wallet-rejection copy", () => {
    expect(parseMarketCreationError(new Error("User rejected the request."))).toMatch(/you rejected the signing request/);
  });
});
