/** /api/lean/snapshot: where the deployment manifest comes from (never an arbitrary request host) and that non-Lean builds answer 404. */
import { describe, it, expect } from "vitest";
import { manifestSource } from "@/app/api/lean/snapshot/route";

describe("manifestSource", () => {
  it("inline JSON wins over everything", () => {
    expect(manifestSource("https://evil.example", { inline: "{}", url: "/lean-deployment.json" })).toEqual({ inline: "{}" });
  });
  it("an absolute configured URL is used as is, whatever the request host", () => {
    expect(manifestSource("https://evil.example", { url: "https://cdn.example/m.json" })).toEqual({ url: "https://cdn.example/m.json" });
  });
  it("a relative URL resolves against our own hosts", () => {
    expect(manifestSource("https://devnet.percolator.trade", { url: "/lean-deployment.json" })).toEqual({ url: "https://devnet.percolator.trade/lean-deployment.json" });
    expect(manifestSource("https://dep-1.vercel.app", { url: "/lean-deployment.json", ownHosts: ["dep-1.vercel.app"] })).toEqual({ url: "https://dep-1.vercel.app/lean-deployment.json" });
    expect(manifestSource("http://localhost:3000", { url: "/lean-deployment.json" })).toEqual({ url: "http://localhost:3000/lean-deployment.json" });
  });
  it("a relative URL never resolves against a foreign Host: falls to this deployment's own URL, or nothing", () => {
    expect(manifestSource("https://evil.example", { url: "/lean-deployment.json", vercelUrl: "dep-1.vercel.app" })).toEqual({ url: "https://dep-1.vercel.app/lean-deployment.json" });
    expect(manifestSource("https://evil.example", { url: "/lean-deployment.json" })).toBeNull();
    expect(manifestSource("https://other.vercel.app", { url: "/lean-deployment.json" })).toBeNull(); // not any *.vercel.app
    expect(manifestSource("https://devnet.percolator.trade.evil.example", { url: "/lean-deployment.json" })).toBeNull();
  });
  it("no manifest configured: null", () => { expect(manifestSource("https://devnet.percolator.trade", {})).toBeNull(); });
});
