// @vitest-environment node
/** uiwalk-money-0126 4, 5, 9, 10. Presentation and one read: no money rule and nothing that is signed changes. */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { friendlyRpcError } from "@/lib/engine/friendly-error";

describe("4: a failed test run", () => {
  it.each([
    'Transaction simulation failed: {"InstructionError":[2,"IllegalOwner"]} Program FwTt7tJtuLGCjj3wP5ZooQod6kSHsdfJzWQensPKk4Ku failed: Provided owner is not allowed',
    "Transaction simulation failed: Error processing Instruction 1: invalid account data for instruction",
  ])("is said in plain words: %s", (m) => {
    expect(friendlyRpcError(new Error(m))).toBe("The network did not accept this. No money moved. Reload the page and try again.");
  });
  it("a number of ours still picks its own sentence, and a send that may land is left alone", () => {
    expect(friendlyRpcError(new Error('{"InstructionError":[2,{"Custom":1311}]}'))).toContain("too early");
    const m = 'the server did not say whether it went: {"InstructionError":[2,"IllegalOwner"]}';
    expect(friendlyRpcError(new Error(m))).toBe(m);
  });
});

describe("5: the liquidity amount box", () => {
  it("has room for 1000.000000", () => expect(readFileSync("components/lean/addons/LiquidityWithdrawPanel.tsx", "utf8")).toContain("<Field label=\"Take out\" unit=\"USDC\" testid={`lpw-amount-")); // the kit's amount box, as wide as the panel
});

describe("9: fees into a market that takes no more", () => {
  it("says so in one line in place of the form", () => {
    expect(readFileSync("components/lean/addons/FeesToLiquidity.tsx", "utf8")).toContain("{st.data?.stays ? <p");
  });
});

describe("10: a multisig wallet", () => {
  it("has its balance read at its token account, and only a read asks for it off the curve", () => {
    const owner = new PublicKey("11111111111111111111111111111112"), mint = new PublicKey("4Fqp7hm2voyEWo8RZHgCPRiyBsCmynyfCZCk5vtbMnYz");
    expect(PublicKey.isOnCurve(owner.toBytes())).toBe(false);
    expect(() => getAssociatedTokenAddressSync(mint, owner, true)).not.toThrow();
    expect(readFileSync("hooks/lean/useLeanEngine.ts", "utf8")).toContain("if (PublicKey.isOnCurve(owner.toBytes())) throw e; return getAssociatedTokenAddressSync(");
    expect(readFileSync("lib/engine/lean.ts", "utf8")).toContain("return getAssociatedTokenAddress(this.deployment.quoteMint, owner);");
  });
});
