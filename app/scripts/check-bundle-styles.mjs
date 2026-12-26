#!/usr/bin/env node
// The built style sheet has the sizes and corners that app/globals.css names. `next build` can end green with the rules of an older design when it finds that build's cache (.next/cache,
// also the one Vercel brings back from the last deployment): the page then stands there with the wrong text sizes, tables run out of their frames, and nothing says so. Runs at the end of `build`.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const RULE = { text: "font-size", radius: "border-radius" };
/** [name of the class, property, value] for each size and corner of the source's @theme blocks */
export function wanted(source) {
  const themes = [...source.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/@theme[^{]*\{([^}]*)\}/g)].map((m) => m[1]).join("\n");
  return [...themes.matchAll(/--(text|radius)-([a-z0-9]+)\s*:\s*([^;]+);/g)].map(([, kind, name, value]) => [`${kind === "radius" ? "rounded" : kind}-${name}`, RULE[kind], value.trim()]);
}
const px = (v) => v.replace(/^0\./, ".");
/** what is missing in the built sheets: a class that is not there, or has another value */
export function missing(source, built) {
  return wanted(source).filter(([cls, prop, value]) => {
    const own = new RegExp(`\\.${cls}\\{[^}]*?${prop}:([^;}!]+)`).exec(built)?.[1].trim();
    if (own === undefined) return true;
    const by = /^var\((--[a-z0-9-]+)\)$/.exec(own)?.[1], got = by ? new RegExp(`${by}:([^;}]+)`).exec(built)?.[1].trim() : own;
    return got === undefined || px(got) !== px(value);
  }).map(([cls, prop, value]) => `.${cls} { ${prop}: ${value} }`);
}
const sheets = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sheets(join(dir, e.name)) : e.name.endsWith(".css") ? [readFileSync(join(dir, e.name), "utf8")] : []));

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const lost = missing(readFileSync("app/globals.css", "utf8"), sheets(process.argv[2] ?? ".next/static").join("\n"));
  if (lost.length) { console.error(`check-bundle-styles: the built style sheet is not this source's:\n  ${lost.join("\n  ")}\nIt comes from an older build's cache. Delete .next/cache and build again (on Vercel: deploy without the build cache, --force). A size that nothing uses any more has to leave app/globals.css.`); process.exit(1); }
  console.log("check-bundle-styles: OK");
}
