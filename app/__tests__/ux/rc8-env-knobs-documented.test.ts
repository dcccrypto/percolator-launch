// @vitest-environment node
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

describe("RC8.5: env knobs are documented in .env.example", () => {
  const text = readFileSync(join(__dirname, "../../.env.example"), "utf8");
  it("lists FAUCET_EXPECTED_MINT_AUTHORITY and NEXT_PUBLIC_V22_MARKETS_JSON (with the market-meta row schema)", () => {
    expect(text).toMatch(/^FAUCET_EXPECTED_MINT_AUTHORITY=/m);
    expect(text).toMatch(/^NEXT_PUBLIC_V22_MARKETS_JSON=/m);
    expect(text).toMatch(/market-meta\.ts schema/);
  });
});
