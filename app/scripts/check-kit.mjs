#!/usr/bin/env node
/**
 * One design system, kept by CI. In components/lean everything outside kit/ takes its pieces from the kit:
 *   control  a <button>, <input>, <select>, <textarea> or <table> made by hand
 *   colour   a hex or rgb colour, or a colour of Tailwind's own palette, instead of a role (text-long, bg-panel)
 *   code     the code font on words (figures use `fig` or <Figure>)
 *   size     a type size outside the scale (text-label, text-body, text-lead, text-market, text-price, text-title)
 * What was there before the kit is counted by file in check-kit.known.json. A count may fall, never rise.
 *   node scripts/check-kit.mjs            check
 *   node scripts/check-kit.mjs --write    lower the known counts to what is there now (never raises one)
 *   node scripts/check-kit.mjs --list X   show every place in files whose path contains X
 */
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const APP = join(dirname(fileURLToPath(import.meta.url)), ".."), KNOWN = join(APP, "scripts/check-kit.known.json");
const PALETTE = "(?:red|green|blue|yellow|amber|orange|emerald|teal|cyan|sky|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone|lime)-\\d{2,3}";
export const RULES = {
  control: { re: /<(?:button|input|select|textarea|table)\b/g, say: "use the kit (Button, IconButton, Field, Segmented, DataTable …)" },
  colour: { re: new RegExp(`#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\\b|\\brgba?\\(|\\b(?:text|bg|border|ring|fill|stroke|from|to|via)-(?:white|black|${PALETTE})\\b`, "g"), say: "use a colour role from globals.css" },
  code: { re: /\bfont-(?:mono|code)\b|--font-(?:mono|jetbrains)/g, say: "words are in Geist; figures use `fig` or <Figure>" },
  size: { re: /\btext-\[\d+(?:\.\d+)?(?:px|rem|em)\]/g, say: "use the type scale" },
};

/** Comments out, line numbers kept; an address such as https:// stays. */
export function code(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " ")).replace(/(^|[^:"'`\w])\/\/[^\n]*/g, "$1");
}
export function find(src) {
  const text = code(src), out = [];
  for (const [rule, { re }] of Object.entries(RULES)) {
    for (const m of text.matchAll(re)) out.push({ rule, line: text.slice(0, m.index).split("\n").length, what: m[0] });
  }
  return out;
}
export function count(found) {
  const n = {};
  for (const f of found) n[f.rule] = (n[f.rule] ?? 0) + 1;
  return n;
}
/** Rules whose count in a file is above the known one. */
export function above(now, known = {}) {
  return Object.keys(now).filter((r) => now[r] > (known[r] ?? 0));
}

/** The sum of each rule over all files: code that only moved to another file raises no sum. */
export function sums(byFile) {
  const n = {};
  for (const k of Object.values(byFile)) for (const [r, c] of Object.entries(k)) n[r] = (n[r] ?? 0) + c;
  return n;
}

/** What --write keeps: a count falls to what is there. It follows code to another file only for a rule whose sum over all files has not risen. */
export function kept(now, known) {
  const risen = known ? above(sums(now), sums(known)) : [], next = {};
  for (const p of Object.keys(now).sort((a, b) => a.localeCompare(b))) {
    const k = Object.fromEntries(Object.entries(now[p]).map(([r, c]) => [r, risen.includes(r) ? Math.min(c, known[p]?.[r] ?? 0) : c]).filter(([, c]) => c > 0));
    if (Object.keys(k).length) next[p] = k;
  }
  return next;
}

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === "kit" || e.name === "__tests__" ? [] : files(p);
    return /\.tsx?$/.test(e.name) ? [p] : [];
  });
}

function main() {
  const all = Object.fromEntries(files(join(APP, "components/lean")).map((p) => [relative(APP, p), find(readFileSync(p, "utf8"))]));
  const list = process.argv.indexOf("--list");
  if (list > 0) {
    for (const [p, f] of Object.entries(all)) if (p.includes(process.argv[list + 1] ?? "")) for (const x of f) console.log(`${p}:${x.line} ${x.rule} ${x.what}`);
    return;
  }
  let known = null;
  try { known = JSON.parse(readFileSync(KNOWN, "utf8")); } catch { /* the first run writes it */ }
  if (process.argv.includes("--write")) {
    const next = kept(Object.fromEntries(Object.entries(all).map(([p, f]) => [p, count(f)])), known);
    writeFileSync(KNOWN, JSON.stringify(next, null, 1) + "\n");
  }
  known = JSON.parse(readFileSync(KNOWN, "utf8"));
  const risen = above(sums(Object.fromEntries(Object.entries(all).map(([p, f]) => [p, count(f)]))), sums(known));
  let bad = 0, left = 0;
  for (const [p, f] of Object.entries(all)) {
    const now = count(f);
    left += f.length;
    for (const r of above(now, known[p]).filter((x) => risen.includes(x))) {
      bad++;
      console.error(`${p}: ${now[r]} × ${r}, ${known[p]?.[r] ?? 0} known: ${RULES[r].say}`);
      for (const x of f) if (x.rule === r) console.error(`  ${p}:${x.line} ${x.what}`);
    }
  }
  if (bad) { console.error(`\n${bad} new place(s) outside the design system. All pieces: /dev-preview/kit`); process.exit(1); }
  console.log(`Design system: nothing new outside the kit (${left} old places left in ${Object.values(all).filter((f) => f.length).length} files).`);
}
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
