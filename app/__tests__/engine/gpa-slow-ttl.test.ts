import { describe, it, expect } from "vitest";
import { leanReadPolicy, isEmptyGpa } from "@/lib/engine/lean-gpa-programs";

const gpa = (program: string) => ({ method: "getProgramAccounts", params: [program, { filters: [{ dataSize: 352 }] }] });
const acct = (a: string) => ({ method: "getAccountInfo", params: [a, { encoding: "base64" }] });
describe("leanReadPolicy (Lean-only longer cache + stale-if-error of config reads)", () => {
  it("does nothing unless the env lists name the program / account (every non-Lean deployment)", () => {
    expect(leanReadPolicy(gpa("RelayProg"), {})).toBeNull();
    expect(leanReadPolicy(gpa("RelayProg"), { LEAN_GPA_SLOW_PROGRAMS: "Other" })).toBeNull();
    expect(leanReadPolicy(acct("Cfg"), { LEAN_GPA_SLOW_PROGRAMS: "Cfg" })).toBeNull();
  });
  it("a listed program scan gets 15 s (env TTL inside (1.5 s, 120 s], else nothing); Core (not listed) and other methods are untouched", () => {
    const env = { LEAN_GPA_SLOW_PROGRAMS: "A, RelayProg" };
    expect(leanReadPolicy(gpa("RelayProg"), env)).toEqual({ ttlMs: 15_000, staleMs: 600_000 });
    expect(leanReadPolicy(gpa("RelayProg"), { ...env, LEAN_GPA_SLOW_TTL_MS: "30000" })!.ttlMs).toBe(30_000);
    expect(leanReadPolicy(gpa("RelayProg"), { ...env, LEAN_GPA_SLOW_TTL_MS: "500" })).toBeNull();
    expect(leanReadPolicy(gpa("RelayProg"), { ...env, LEAN_GPA_SLOW_TTL_MS: "999999" })).toBeNull();
    expect(leanReadPolicy(gpa("CoreProg"), env)).toBeNull();
    expect(leanReadPolicy({ method: "getBalance", params: ["RelayProg"] }, env)).toBeNull();
    expect(leanReadPolicy({ method: "getProgramAccounts" }, env)).toBeNull();
  });
  it("a listed static account read gets 60 s; stale window defaults to 10 min, is configurable up to 1 h and falls back on nonsense", () => {
    const env = { LEAN_STATIC_ACCOUNTS: "Cfg,Reg" };
    expect(leanReadPolicy(acct("Cfg"), env)).toEqual({ ttlMs: 60_000, staleMs: 600_000 });
    expect(leanReadPolicy(acct("Dex"), env)).toBeNull();
    expect(leanReadPolicy(acct("Reg"), { ...env, LEAN_STALE_IF_ERROR_MS: "60000" })!.staleMs).toBe(60_000);
    expect(leanReadPolicy(acct("Reg"), { ...env, LEAN_STALE_IF_ERROR_MS: "99999999" })!.staleMs).toBe(600_000);
    expect(leanReadPolicy(acct("Reg"), { ...env, LEAN_STALE_IF_ERROR_MS: "x" })!.staleMs).toBe(600_000);
  });
  it("an empty scan result is never cached long", () => {
    expect(isEmptyGpa({ result: [] })).toBe(true);
    expect(isEmptyGpa({ result: { value: [] } })).toBe(true);
    expect(isEmptyGpa({ result: [{ pubkey: "x" }] })).toBe(false);
    expect(isEmptyGpa({ result: { value: [{}] } })).toBe(false);
    expect(isEmptyGpa({ result: { value: null } })).toBe(true);
  });
});
