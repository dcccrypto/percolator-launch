// Reads vitest's JSON report of the rows in real-rows.json and fails unless every one of them ran and passed: a row that was skipped is not a row that passed.
//   node check.mjs <report.json>
//   node check.mjs <report.json> next      the report of the second run: the files of the list's `next`, on its programs
import { appendFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** `report` as `vitest run --reporter=json` writes it, `files` = { path under app/: rows it must run }, `ran` = how the step that ran them ended (an error outside every row shows only there). */
export function judge(report, files, ran = "success") {
  const problems = [], counts = {};
  const results = report?.testResults ?? [];
  if (!report) problems.push("no report: the rows did not run");
  for (const [file, want] of Object.entries(files)) {
    const found = results.filter((r) => r.name.replaceAll("\\", "/").endsWith(`/${file}`));
    const rows = found.flatMap((r) => r.assertionResults ?? []), passed = rows.filter((a) => a.status === "passed").length;
    counts[file] = { passed, want };
    if (!found.length) { problems.push(`${file}: did not run`); continue; }
    for (const a of rows) if (a.status !== "passed") problems.push(`${a.status === "failed" ? "failed" : `not run (${a.status})`}: ${file} > ${a.fullName.trim()}`);
    for (const r of found) if (r.status !== "passed" && !(r.assertionResults ?? []).some((a) => a.status === "failed")) problems.push(`${file}: ${r.message || `the file is ${r.status}`}`);
    if (rows.length !== want) problems.push(`${file}: ${rows.length} rows, the list names ${want} (a row added or taken away goes into real-rows.json in the same change)`);
  }
  for (const r of results) if (!Object.keys(files).some((f) => r.name.replaceAll("\\", "/").endsWith(`/${f}`))) problems.push(`${r.name}: ran and is not in the list`);
  if (report && (report.success !== true || ran !== "success") && !problems.length) problems.push("the run as a whole did not pass (an error outside the rows: see the log)");
  const passed = Object.values(counts).reduce((n, c) => n + c.passed, 0), total = Object.values(files).reduce((n, c) => n + c, 0);
  return { ok: problems.length === 0 && passed === total, passed, total, counts, problems };
}

/** the files and the programs of the second run: devnet's, with those of `next` in their place */
export const nextOf = (list) => ({ ...list, files: list.next.files, programs: [...list.programs.filter((p) => !list.next.programs.some((n) => n.name === p.name)), ...list.next.programs.map((p) => ({ ...p, next: list.next.name }))] });

function main(path, part) {
  const all = JSON.parse(readFileSync(new URL("./real-rows.json", import.meta.url), "utf8"));
  if (part === "next" && !all.next) { const none = "Real program rows: the list names no next programs, so nothing ran on any"; console.log(none); if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${none}\n`); return; }
  const list = part === "next" ? nextOf(all) : all;
  let report = null;
  try { report = JSON.parse(readFileSync(path, "utf8")); } catch { /* said by judge */ }
  const j = judge(report, list.files, process.env.ROWS_RAN || undefined);
  const text = [
    `## Real program rows${part === "next" ? ` on the next programs (${list.next.name})` : ""}: ${j.ok ? "GREEN" : "RED"}, ${j.passed} of ${j.total} rows passed`,
    `commit ${process.env.ROWS_HEAD || "unknown"}, percolator-sdk test world ${list.sdk}`,
    "",
    ...Object.entries(j.counts).map(([f, c]) => `- ${f}: ${c.passed} of ${c.want}`),
    ...(j.problems.length ? ["", "Why red:", ...j.problems.map((p) => `- ${p.split("\n")[0]}`)] : []),
    "",
    "Program files the rows were asked to run on (each is read from devnet, or from percolator-lean where it says next, and must have this sha256 before a row starts):",
    ...list.programs.map((p) => `- ${p.name}.so ${p.sha256}${p.standIn ? ` (a stand-in ${p.standIn})` : ""}${p.next ? ` (next: ${p.next})` : ""}`),
  ].join("\n");
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  process.exitCode = j.ok ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main(process.argv[2], process.argv[3]);
