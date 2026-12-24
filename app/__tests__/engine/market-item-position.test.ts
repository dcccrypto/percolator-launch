import { describe, it, expect } from "vitest";
import { positionOf } from "../../lib/engine/addons/views/read";

describe("the wallet's position on a market card (Close position needs it)", () => {
  const mark = 150_000_000n;
  it("is found by label on a market of the base deployment", () => {
    expect(positionOf("SOL", [{ marketId: "SOL", side: "long", notional: 5n } as never], undefined, mark)).toEqual({ side: "long", notional: 5n });
  });
  it("comes from the risk controller's taker record on a launcher market that has no label (the Close position button was disabled)", () => {
    expect(positionOf(undefined, [], { signed: 2_500_000n, recSigned: 0n }, mark)).toEqual({ side: "long", notional: 375_000_000n });
    expect(positionOf(undefined, [], { signed: -10_000_000n, recSigned: 0n }, mark)).toEqual({ side: "short", notional: 1_500_000_000n });
  });
  it("is null when the wallet holds nothing", () => {
    expect(positionOf(undefined, [], { signed: 0n, recSigned: 0n }, mark)).toBeNull();
    expect(positionOf(undefined, [], undefined, mark)).toBeNull();
    expect(positionOf("SOL", [], undefined, mark)).toBeNull();
  });
});
