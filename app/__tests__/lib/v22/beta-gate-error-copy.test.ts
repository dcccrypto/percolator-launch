/**
 * Beta-gate refusal copy 140..153 (percolator-prog #832, docs/beta-gate-abi.md §1). Deposit refusals 141 / 142 / 143 / 145 say
 * the beta caps top-ups and to send at most what restores margin; 143 is a per-market cap; 146 is retired; 147..153 are mapped.
 */
import { afterEach, describe, expect, it } from "vitest";
import { PublicKey, TransactionInstruction } from "@solana/web3.js";
import { SimulationRefusal } from "@/lib/tx";
import { resolveUserMessage } from "@/lib/limits/user-message";
import { resolveDevnetProgramIds } from "@/lib/program-ids";
import { V22_ERROR_CODE_MAP } from "@/lib/v22/error-copy";
import { WRAPPER_ERR_V22 } from "@/lib/v22/wrapper-errors";
import { __setDevnetV22ForTest } from "@/lib/v22/flag";
import { __setDevnetV21ForTest } from "@/lib/v21/flag";

const wrapper = new PublicKey(resolveDevnetProgramIds().wrapper);
const refusal = (code: number) =>
  new SimulationRefusal({ InstructionError: [0, { Custom: code }] }, [`Program ${wrapper.toBase58()} failed: custom program error: 0x${code.toString(16)}`], [
    new TransactionInstruction({ programId: wrapper, keys: [], data: Buffer.from([2]) }),
  ]);

const DEPOSIT_CODES = [141, 142, 143, 145] as const;
const TOP_UP = /The beta caps top-ups: send at most what restores your margin\./;

describe("beta gate codes 140..153", () => {
  it("names match the program's allocation", () => {
    const W = WRAPPER_ERR_V22;
    expect([W.OracleStaleOpen, W.BetaNotAllowlisted, W.BetaWalletDepositCap, W.BetaMarketTvlCap, W.BetaReduceOnly, W.BetaGateInvalid, W.BetaAdminOnly,
      W.BetaLaunchRule, W.BetaMarketLimit, W.BetaOiCap, W.BetaFeeRaise, W.BetaMarketNotTerminal, W.BetaBondUnsettled, W.BetaNotEvictable]).toEqual(
      [140, 141, 142, 143, 144, 145, 146, 147, 148, 149, 150, 151, 152, 153]);
  });
  it.each([140, 141, 142, 143, 144, 145, 147, 148, 149, 150, 151, 152, 153])("code %i has plain copy that says nothing was sent or what still works", (c) => {
    const s = V22_ERROR_CODE_MAP[c];
    expect(s).toBeTruthy();
    expect(s).toMatch(/Nothing was sent|can still/);
    expect(s).not.toMatch(/Custom|0x/);
  });
  it.each(DEPOSIT_CODES)("plain map %i: says the beta caps top-ups", (c) => {
    expect(V22_ERROR_CODE_MAP[c]).toMatch(TOP_UP);
  });
  it("143 describes a per-market cap, not a global one", () => {
    expect(V22_ERROR_CODE_MAP[143]).toMatch(/This market's/);
    expect(V22_ERROR_CODE_MAP[143]).not.toMatch(/beta is full/i);
  });
  it("non-deposit refusals do not carry the top-up line", () => {
    for (const c of [140, 144, 147, 148, 149, 150, 151, 152, 153]) expect(V22_ERROR_CODE_MAP[c]).not.toMatch(/top-ups/);
  });
});

describe("structured message (resolveUserMessage)", () => {
  afterEach(() => { __setDevnetV22ForTest(null); __setDevnetV21ForTest(null); });
  const run = (code: number, extra: Record<string, unknown> = {}) => {
    __setDevnetV22ForTest(true);
    __setDevnetV21ForTest(true);
    return resolveUserMessage(refusal(code), { surface: "any", ...extra });
  };
  it.each(DEPOSIT_CODES)("%i without a figure: top-ups are capped, no number", (c) => {
    const m = run(c);
    expect(m.body).toMatch(TOP_UP);
    expect(m.body).not.toMatch(/\$|about/);
  });
  it.each(DEPOSIT_CODES)("%i with the on-screen shortfall: shows that number", (c) => {
    const m = run(c, { marginShortfallLabel: "$12.50" });
    expect(m.body).toMatch(/The beta caps top-ups: send at most about \$12\.50, what restores your margin\./);
  });
  it.each([147, 148, 149, 150, 151, 152, 153])("%i resolves to its own line, never the generic fallback", (c) => {
    const m = run(c);
    expect(m.body).toBe(V22_ERROR_CODE_MAP[c]);
    expect(m.body).not.toMatch(/Something went wrong/);
  });
});
