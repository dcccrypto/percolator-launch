// @vitest-environment node
/**
 * Port of launch #3904: playground access checks must fail closed on a non-finite clock
 * (NaN / ±Infinity) rather than treating `NaN >= exp` as unexpired.
 */
import { describe, expect, it } from "vitest";
import {
  judgeAccessCode,
  mintSession,
  readSession,
  sessionGrantsAccess,
  SESSION_TTL_SECONDS,
} from "@/lib/playground-access";

const SECRET = "s".repeat(40);
const NOW = 1_800_000_000_000;
const ENV = { PLAYGROUND_ACCESS_SECRET: SECRET };

describe("playground-access non-finite clock fail-closed (#3904)", () => {
  it("non-finite clock refuses valid sessions instead of failing open", async () => {
    const tok = await mintSession("u1", 5, SECRET, NOW);
    for (const bad of [NaN, -Infinity, Infinity]) {
      expect(await readSession(tok, SECRET, bad)).toBeNull();
      expect(await sessionGrantsAccess(tok, ENV, bad)).toBe(false);
    }
  });

  it("non-finite clock closes the judge door when UNTIL is set", () => {
    const env = {
      PLAYGROUND_JUDGE_ACCESS_CODE: "j".repeat(30),
      PLAYGROUND_JUDGE_ACCESS_UNTIL: "2026-12-31T23:59:59Z",
    };
    for (const bad of [NaN, -Infinity, Infinity]) {
      expect(judgeAccessCode(env, bad)).toBeNull();
    }
  });

  it("control: finite clock still accepts before expiry and refuses at expiry", async () => {
    const tok = await mintSession("u1", 5, SECRET, NOW);
    const expMs = (Math.floor(NOW / 1000) + SESSION_TTL_SECONDS) * 1000;
    expect(await sessionGrantsAccess(tok, ENV, expMs - 1)).toBe(true);
    expect(await sessionGrantsAccess(tok, ENV, expMs)).toBe(false);
  });
});
