// @vitest-environment node
/**
 * ux-1209 F11: the landing's first screen — one sentence of value, one primary action that lands in a market, an honest
 * devnet line, and no "60s" launch promise (a devnet launch asks for a seed and today fails in pre-check; AUDIT F2).
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const src = readFileSync(resolve(process.cwd(), "app/page.tsx"), "utf8");
const hero = src.slice(src.indexOf("─── Hero ───"), src.indexOf("─── Live market rail ───"));

describe("landing hero (F11)", () => {
  it("says what you can do in one sentence", () => {
    expect(hero).toContain("Go long or short on any Solana token that has a live DEX pool, with up to");
  });
  it("has exactly one primary action, and it lands in a live market", () => {
    expect(hero.match(/variant="primary"/g)?.length).toBe(1);
    expect(hero).toMatch(/<ButtonLink href="\/trade" variant="primary"/);
    expect(hero).toContain("Start trading with free test funds");
    // a 390 px phone gets a short label (the long one overflowed the viewport in the after-run)
    expect(hero).toContain('<span className="sm:hidden">Start trading free</span>');
  });
  it("labels devnet honestly next to the action, only on devnet, and names the SOL a trade needs", () => {
    expect(hero).toContain('data-testid="landing-devnet-line"');
    expect(hero).toMatch(/getNetwork\(\) === "devnet" && \(\s*<p data-testid="landing-devnet-line"/);
    expect(hero).toMatch(/nothing here is real money/i);
    expect(hero).toMatch(/devnet SOL for network fees/);
    expect(hero).not.toMatch(/beta/i);
  });
  it("/create makes no seconds promise either", () => {
    const create = readFileSync(resolve(process.cwd(), "app/create/page.tsx"), "utf8");
    expect(create).not.toMatch(/~60 seconds/);
  });
  it("makes no 60-second launch promise", () => {
    expect(hero).not.toMatch(/60s|60 seconds/i);
  });
});
