import { describe, it, expect } from "vitest";
import { EngineRefusal } from "@/lib/engine/send";
import { staleFeedLaunchLine } from "@/lib/engine/addons/launcher/flows";

describe("a launch step refused because the Pyth feed is quiet", () => {
  it("says so in plain words and that nothing is lost (code 300 adapter.feedStale)", () => {
    const e = new EngineRefusal(300, "FeedRelay refused: adapter.feedStale (300)", "2/2 activate");
    expect(staleFeedLaunchLine(e)).toBe("The price feed has not updated in the last 60 seconds, so this step was refused and nothing was changed. The feed updates on its own: press Finish launch again in a minute.");
  });
  it("leaves every other refusal alone", () => {
    expect(staleFeedLaunchLine(new EngineRefusal(1130, "markOffFeed", "2/2"))).toBeNull();
    expect(staleFeedLaunchLine(new Error("boom"))).toBeNull();
  });
});
