// @vitest-environment node
/**
 * The two names, said the same everywhere (Khubair, 27 Dec, F45): what people read calls the market's loss buffer its "insurance fund", and the money traders trade against its "vault".
 * Every string and JSX text of the app is searched (comments, imports and object keys are not read by anybody): no "loss buffer", and no "vault" where the fund is meant.
 * Code names, ids and program words stay what they are.
 */
import { describe, expect, it } from "vitest";
import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { readSource, toPosixPath } from "../helpers/source-scan";

const ROOT = process.cwd();
function sources(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) { if (e !== "__tests__" && e !== "node_modules") sources(p, out); }
    else if (/\.tsx?$/.test(e)) out.push(p);
  }
  return out;
}
/** every string, template part and JSX text of a source file */
export function words(src: string, name = "x.tsx"): { line: number; text: string }[] {
  const sf = ts.createSourceFile(name, src, ts.ScriptTarget.Latest, true, name.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS), out: { line: number; text: string }[] = [];
  const push = (n: ts.Node, t: string) => out.push({ line: sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1, text: t.replace(/\s+/g, " ").trim() });
  const visit = (n: ts.Node): void => {
    if (ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) return;
    if (ts.isPropertyAssignment(n) && ts.isStringLiteral(n.name)) { visit(n.initializer); return; }
    if (ts.isStringLiteralLike(n) || ts.isJsxText(n)) push(n, n.text);
    else if (ts.isTemplateExpression(n)) { push(n, [n.head.text, ...n.templateSpans.map((s) => s.literal.text)].join("…")); n.templateSpans.forEach((s) => visit(s.expression)); return; }
    ts.forEachChild(n, visit);
  };
  visit(sf);
  return out;
}
/** in words: a key of a read ("loss-buffers") is a code name */
const OLD = /loss\s+buffers?/i;
/** "buffer" as a word of a sentence; a test id, a key and a kind have no spaces */
const BUFFER = /\s.*\b[Bb]uffers?\b|\b[Bb]uffers?\b.*\s|^Buffer$/;
/** "vault" said of the fund: money is staked in it, or it pays what a trader cannot */
const FUND_AS_VAULT = /\bstak(e|es|ed|ing)\b (\S+ ){0,4}vaults?\b|\bvaults?\b (\S+ ){0,2}(takes no (new )?stake|pays first|was used up)|\bvault's stake/i;
/** where the fund is spoken of on the Lean build */
const LEAN = /^(components\/lean|lib\/engine|lib\/stake-page|hooks\/lean|app\/(stake|earn|my-markets|portfolio|create|trade|markets)\/)/;
/** the pages of the rust engine, which a Lean build never downloads, and words of the network's own buffers */
const NOT_LEAN = /RustPage|^app\/stake\/page\.tsx$|^app\/earn\/\[slab\]/;

describe("the insurance fund and the vault, by their names", () => {
  const files = [...sources(join(ROOT, "app")), ...sources(join(ROOT, "components")), ...sources(join(ROOT, "lib")), ...sources(join(ROOT, "hooks"))];
  const all = files.flatMap((f) => { const at = toPosixPath(relative(ROOT, f)); return words(readSource(f), at).map((w) => ({ at, ...w })); });
  const hits = (re: RegExp, among = all) => among.filter((w) => re.test(w.text)).map((w) => `${w.at}:${w.line} ${w.text.slice(0, 140)}`);
  it("reads the app (never a vacuous pass)", () => {
    expect(files.length).toBeGreaterThan(500);
    expect(hits(/insurance fund/i).length).toBeGreaterThan(20);
    expect(hits(/\bvault\b/i).length).toBeGreaterThan(40);
  });
  it("nothing anybody can read says loss buffer", () => { expect(hits(OLD)).toEqual([]); });
  it("no sentence of the Lean pages says buffer or calls the fund a vault", () => {
    const lean = all.filter((w) => LEAN.test(w.at) && !NOT_LEAN.test(w.at));
    expect(lean.length).toBeGreaterThan(1_000);
    expect(hits(BUFFER, lean)).toEqual([]);
    expect(hits(FUND_AS_VAULT, lean)).toEqual([]);
  });
  it("NEGATIVE CONTROL: the sweep finds the old words in text, in attributes and in templates, and reads no comment and no key", () => {
    const src = `// a loss buffer in a comment
      const k = { "the loss buffer": 1 };
      const a = <div title="Your loss buffer">Add to the buffer<p data-testid="buffer-add">{\`Stake in \${n}'s vault\`}</p>{ok ? "The vault takes no new stake" : "fine"}</div>;`;
    const w = words(src).map((x) => x.text);
    expect(w.filter((t) => OLD.test(t))).toEqual(["Your loss buffer"]);
    expect(w.filter((t) => BUFFER.test(t))).toEqual(["Your loss buffer", "Add to the buffer"]);
    expect(w.filter((t) => FUND_AS_VAULT.test(t))).toEqual(["Stake in …'s vault", "The vault takes no new stake"]);
  });
  /** F47 (Khubair, 27 Dec): a trader sees no deposit and no withdrawal: one amount goes in, a close pays to the wallet. The vault and the Stake page keep both words */
  it("nothing a trader reads says deposit, withdraw or market account", () => {
    const TRADER = /^(components\/lean\/addons\/(SeatTicket|LeverSlider|ClosedSeats|lever-words|seat-ticket\/)|components\/lean\/app\/(terminal|trade)\/|components\/lean\/app\/pages\/(portfolio\/Positions|LeanTry)|lib\/engine\/addons\/seat\/|hooks\/lean\/addons\/useSeat)/;
    const among = all.filter((w) => TRADER.test(w.at) && !/\byour vault\b/.test(w.text)); // said to the owner of a vault expect(new Set(among.map((w) => w.at)).size).toBeGreaterThan(20);
    expect(hits(/(^|[\s"'(])([Dd]eposit(s|ed|ing)?|[Ww]ithdr(aw|awn|awal|awals|ew))\b.*\s|\s.*\b([Dd]eposit|[Ww]ithdraw)|market account|^(Deposit|Withdraw)$/, among)).toEqual([]);
  });
});
