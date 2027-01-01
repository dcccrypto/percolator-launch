// @vitest-environment node
/** The gate of the "Real program rows" workflow: what makes it red, and that its list names what the app expects. */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { judge, nextOf } from "../scripts/real-rows/check.mjs";
import { nextFile, programFile } from "../scripts/real-rows/fetch.mjs";
import list from "../scripts/real-rows/real-rows.json";
import { STAKE_LOCK_BUILD } from "@/lib/engine/addons/views/programs-now";

const files = { "__tests__/a.it.test.ts": 2, "__tests__/b.it.test.ts": 1 };
const row = (title: string, status = "passed") => ({ status, fullName: `rows ${title}` });
const file = (name: string, rows: ReturnType<typeof row>[], status = "passed", message = "") => ({ name: `/runner/site/app/${name}`, status, message, assertionResults: rows });
const green = () => ({ success: true, testResults: [file("__tests__/a.it.test.ts", [row("one"), row("two")]), file("__tests__/b.it.test.ts", [row("three")])] });

describe("the rows are green only when every one of them ran and passed", () => {
  it("all passed", () => {
    expect(judge(green(), files)).toMatchObject({ ok: true, passed: 3, total: 3, problems: [] });
  });
  it.each(["skipped", "pending", "todo", "failed"])("one row %s, and the run itself calls that a success", (status) => {
    const r = green(); r.testResults[0]!.assertionResults[1] = row("two", status);
    const j = judge(r, files);
    expect(j).toMatchObject({ ok: false, passed: 2 }); expect(j.problems[0]).toContain("rows two");
  });
  it("a file that did not run", () => {
    const r = green(); r.testResults.pop();
    expect(judge(r, files).ok).toBe(false);
  });
  it("a row that is gone, and one that the list does not name", () => {
    const fewer = green(); fewer.testResults[0]!.assertionResults.pop();
    expect(judge(fewer, files).ok).toBe(false);
    const more = green(); more.testResults[1]!.assertionResults.push(row("four"));
    expect(judge(more, files).ok).toBe(false);
  });
  it("a file that broke outside its rows, an error outside every file, and no report", () => {
    const broken = green(); broken.testResults[1] = file("__tests__/b.it.test.ts", [row("three")], "failed", "a hook failed");
    expect(judge(broken, files).problems).toContain("__tests__/b.it.test.ts: a hook failed");
    expect(judge({ ...green(), success: false }, files).ok).toBe(false);
    expect(judge(green(), files, "failure").ok).toBe(false);
    expect(judge(null, files)).toMatchObject({ ok: false, passed: 0 });
  });
});

describe("a program file is taken only by its hash", () => {
  const body = Buffer.from("a program"), pin = { name: "p", programData: "D", len: body.length, sha256: createHash("sha256").update(body).digest("hex") };
  const account = (file: Buffer, owner = "BPFLoaderUpgradeab1e11111111111111111111111", tail = 4) => {
    const head = Buffer.alloc(45); head.writeUInt32LE(3, 0); head.writeBigUInt64LE(77n, 4);
    return { owner, data: [Buffer.concat([head, file, Buffer.alloc(tail)]).toString("base64"), "base64"] };
  };
  it("the file, without the account's header and the zeros behind it", () => {
    expect(programFile(pin, account(body))).toEqual({ file: body, slot: 77 });
  });
  it.each([["another build", account(Buffer.from("A program"))], ["a longer build that begins the same", account(Buffer.from("a program, and more"))], ["a shorter one", account(Buffer.from("a prog"), undefined, 0)], ["another owner", account(body, "11111111111111111111111111111111")], ["no account", null]] as const)("%s is refused", (_, a) => {
    expect(() => programFile(pin, a)).toThrow(/^p: /);
  });
});

describe("the rows on the next programs", () => {
  const file = Buffer.from("the next program"), pin = { name: "p", url: "", len: file.length, sha256: createHash("sha256").update(file).digest("hex") };
  it("a file of the next update is taken only by its hash and length", () => {
    expect(nextFile(pin, gzipSync(file))).toEqual(file);
    expect(() => nextFile(pin, gzipSync(Buffer.from("The next program")))).toThrow(/^p: another file/);
    expect(() => nextFile({ ...pin, len: 1 }, gzipSync(file))).toThrow(/^p: another file/);
  });
  it("are judged by their own list, and the programs named are devnet's with the next ones in their place", () => {
    const l = nextOf({ files: { a: 1, b: 2 }, programs: [{ name: "p", sha256: "old" }, { name: "q", sha256: "same" }], next: { name: "update", files: { b: 2 }, programs: [pin] } });
    expect(l.files).toEqual({ b: 2 });
    expect(l.programs.map((p: { name: string; sha256: string; next?: string }) => [p.name, p.sha256, p.next])).toEqual([["q", "same", undefined], ["p", pin.sha256, "update"]]);
  });
  const next = (list as { next?: { files: Record<string, number>; programs: { name: string; sha256: string; url: string }[] } }).next;
  it.skipIf(!next)("the list's own: files of the first run with the same number of rows, programs that devnet runs in another build, each from a fixed commit", () => {
    for (const [f, n] of Object.entries(next!.files)) expect((list.files as Record<string, number>)[f], f).toBe(n);
    for (const p of next!.programs) { const live = list.programs.find((q) => q.name === p.name); expect(live, p.name).toBeTruthy(); expect(p.sha256).not.toBe(live!.sha256); expect(p.url).toMatch(/^https:\/\/raw\.githubusercontent\.com\/dcccrypto\/percolator-lean\/[0-9a-f]{40}\//); }
  });
});

describe("the list", () => {
  const app = join(__dirname, "..");
  it("names files that are there, and no file twice", () => {
    for (const f of Object.keys(list.files)) expect(existsSync(join(app, f)), f).toBe(true);
    expect(new Set(list.programs.map((p) => p.name)).size).toBe(list.programs.length);
  });
  it("is run with no retry: the config retries three times in CI, and a row that passes on a later try has not passed", () => {
    expect(readFileSync(join(app, "..", ".github", "workflows", "real-rows.yml"), "utf8")).toMatch(/pnpm exec vitest run \$files --retry=0 [^]*pnpm exec vitest run \$files --retry=0 /);
  });
  it("holds the opening-stake build that the page expects", () => {
    expect(list.programs.find((p) => p.name === "opening_stake")).toMatchObject({ len: STAKE_LOCK_BUILD.bytes, sha256: STAKE_LOCK_BUILD.sha256 });
  });
  it("takes the SDK's test world at the commit of the SDK that the app is built with", () => {
    const pkg = JSON.parse(readFileSync(join(app, "package.json"), "utf8")) as { dependencies: Record<string, string> };
    const built = /-([0-9a-f]{7,})\.tgz$/.exec(pkg.dependencies["@percolator/lean"]!)![1]!;
    expect(list.sdk.startsWith(built)).toBe(true);
  });
});
