// @vitest-environment node
/** scripts/check-node-reads.mjs: a new direct read of rent or a SOL balance is named with file and line; the repo has none outside the list. */
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const REPO = path.resolve(__dirname, "../../..");
type Files = [string, string][];
const { problems, readsIn, sources, ALLOWED } = (await import(pathToFileURL(path.join(REPO, "scripts/check-node-reads.mjs")).href)) as {
  problems: (f: Files, allowed?: Record<string, [number, string]>) => string[]; readsIn: (t: string) => number[]; sources: (root: string) => Files; ALLOWED: Record<string, [number, string]>;
};

describe("reads of rent and SOL balances", () => {
  it("the app asks through lib/rent-read.ts, or the file is in the list", () => {
    const files = sources(REPO); expect(files.length).toBeGreaterThan(500); expect(problems(files)).toEqual([]);
  });
  it.each([
    ["a call", "const v = await conn.getBalance(at);"], ["with a question mark", "await conn?.getBalance?.(at)"], ["over two lines", "await connection\n  .getMinimumBalanceForRentExemption(165)"],
    ["by its name", 'conn["getBalance"](at)'], ["bound", "const ask = conn.getBalance.bind(conn);"], ["with the slot", "conn.getBalanceAndContext(at)"],
    ["the token library's own", "await getMinimumBalanceForRentExemptMint(conn)"], ["as plain JSON-RPC", 'body: JSON.stringify({ jsonrpc: "2.0", method: "getBalance", params })'],
    ["after an address in a string", 'const u = "https://x.y"; conn.getBalance(at);'], ["after a comment on the line", "/* sol */ conn.getBalance(at)"],
  ])("sees %s", (_, code) => { expect(readsIn(code)).toHaveLength(1); });
  it.each([
    ["a comment", "// conn.getBalance(at)\n/* conn.getBalance(at)\n conn.getBalance(at) */"], ["the type", 'conn: Pick<Connection, "getBalance">'], ["a question whether it is there", 'typeof conn.getBalance === "function"'],
    ["the list of relayed methods", 'new Set(["getBalance", "getMinimumBalanceForRentExemption"])'], ["another method", "conn.getBalances(at); getTokenBalance(at)"],
  ])("leaves %s alone", (_, code) => { expect(readsIn(code)).toEqual([]); });
  it("names file and line; a file of the list may not grow, and the list may not be larger than the code", () => {
    const two = "a();\nconn.getBalance(x);\nconn.getBalance(y);", may = (n: number): Record<string, [number, string]> => ({ "app/a.ts": [n, "shown"] });
    expect(problems([["app/b.ts", two]], {})[0]).toMatch(/^app\/b\.ts:2,3: /); expect(problems([["app/a.ts", two]], may(1))).toHaveLength(1); expect(problems([["app/a.ts", two]], may(2))).toEqual([]);
    expect(problems([["app/a.ts", two]], may(3))[0]).toContain("lower it"); expect(problems([], may(1))[0]).toContain("no such file");
    expect(problems([["app/lib/rent-read.ts", two]], {})).toEqual([]); expect(Object.values(ALLOWED).every(([n, why]) => n > 0 && why.length > 4)).toBe(true);
  });
});
