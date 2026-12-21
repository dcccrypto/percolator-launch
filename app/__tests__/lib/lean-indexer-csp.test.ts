import { describe, it, expect } from "vitest";
import { leanIndexerConnectSrc } from "@/lib/lean-indexer-csp";

describe("leanIndexerConnectSrc", () => {
  it("allows exactly the configured https origin, or an http loopback origin", () => {
    expect(leanIndexerConnectSrc("https://idx.example.com/some/path")).toBe("https://idx.example.com ");
    expect(leanIndexerConnectSrc("http://127.0.0.1:8791")).toBe("http://127.0.0.1:8791 ");
    expect(leanIndexerConnectSrc("http://localhost:8791/")).toBe("http://localhost:8791 ");
  });
  it("adds nothing for unset, malformed, plain-http remote, credentials or other schemes", () => {
    for (const v of [undefined, "", "not a url", "http://idx.example.com", "ftp://x.y", "https://u:p@idx.example.com", "javascript:alert(1)", "https://a.com; script-src *", "https://*", "https://*.example.com", "https://a.com;script-src", "https://a.com,https://evil.com", "https://a.com script-src", "https://a_b.com"]) expect(leanIndexerConnectSrc(v)).toBe("");
  });
});
