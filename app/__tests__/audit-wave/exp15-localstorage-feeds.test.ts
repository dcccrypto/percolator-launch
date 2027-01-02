import { describe, it, expect, beforeEach } from "vitest";
import { listFeeds, resetFeedCache } from "@/lib/feeds/client";

describe("Idea #17: Corrupted localStorage in listFeeds() returns malformed object without parseFeeds validation", () => {
  beforeEach(() => {
    resetFeedCache();
    window.localStorage.clear();
  });

  it("17-repro: corrupted localStorage entry causes listFeeds() on transient API error to return malformed {stale:true} with feeds=undefined", async () => {
    window.localStorage.setItem("percolator:lean:feeds:v1", JSON.stringify({ garbage: true }));
    const failingFetch: typeof fetch = async () => new Response("err", { status: 503 });
    const res = await listFeeds(failingFetch);
    // Expected: corrupted localStorage must be validated via parseFeeds() and dropped (return null), NEVER return { stale: true, feeds: undefined }!
    expect(res === null || Array.isArray(res.feeds)).toBe(true);
  });

  it("17-control: valid localStorage entry on transient API error returns stale FeedList with valid feeds array", async () => {
    window.localStorage.setItem("percolator:lean:feeds:v1", JSON.stringify({ program: "11111111111111111111111111111111", set: "11111111111111111111111111111111", feeds: [] }));
    const failingFetch: typeof fetch = async () => new Response("err", { status: 503 });
    const res = await listFeeds(failingFetch);
    expect(res).not.toBeNull();
    expect(res!.stale).toBe(true);
    expect(Array.isArray(res!.feeds)).toBe(true);
  });
});
