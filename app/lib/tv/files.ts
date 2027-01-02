/** Build time only (next.config.ts). The library's two large files, the one it starts with first: the trade page asks for them early (ahead.ts). Their names carry a hash, so they are looked up. */
import { readdirSync } from "node:fs";

export function tvAheadFiles(dir: string): string {
  let all: string[];
  try { all = readdirSync(dir); } catch { return ""; }
  return [/^library\.[0-9a-f]+\.js$/, /^chartapi-local-transport-direct\.[0-9a-f]+\.js$/].flatMap((name) => all.filter((f) => name.test(f)).slice(0, 1)).map((f) => `/charting_library/bundles/${f}`).join(" ");
}
