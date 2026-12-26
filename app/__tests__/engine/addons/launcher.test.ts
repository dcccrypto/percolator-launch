// @vitest-environment node
import { describe, it, expect } from "vitest";
import { feeSplit } from "@/lib/engine/addons/launcher/plans";

const cfg = { protocolBps: 2000n, bufferBps: 1200n };

describe("feeSplit", () => {
  it("fee split: protocol 20% / stakers 12% / creator takes the remainder 68%", () => {
    expect(feeSplit(cfg)).toEqual({ protocolBps: 2000n, bufferBps: 1200n, creatorBps: 6800n });
  });
});
