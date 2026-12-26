// @vitest-environment node
import { describe, it, expect } from "vitest";
import { creatorBps } from "@/lib/engine/addons/launcher/split";

describe("fee split", () => {
  it("protocol 20% / stakers 12% / creator takes the remainder 68%", () => {
    expect(creatorBps({ protocolBps: 2000n, bufferBps: 1200n, liquidityBps: 0n })).toBe(6800n);
  });
  it("with a part for the liquidity: protocol 20% / liquidity 48% / stakers 16% / creator takes the remainder 16%", () => {
    expect(creatorBps({ protocolBps: 2000n, bufferBps: 1600n, liquidityBps: 4800n })).toBe(1600n);
  });
});
