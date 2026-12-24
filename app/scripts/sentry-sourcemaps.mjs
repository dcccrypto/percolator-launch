// Post-build: upload source maps to Sentry for release = commit SHA. No-op unless SENTRY_AUTH_TOKEN is set.
// Never fails the build: any problem is logged (without secrets) and the script exits 0.
// Env: SENTRY_AUTH_TOKEN, SENTRY_ORG, SENTRY_PROJECT (+ SENTRY_URL for non-default region).
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, statSync, unlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// Run npx from a neutral cwd: inside this pnpm workspace npx resolves @sentry/cli to a local install without its binary.
const CWD = os.tmpdir();

const token = process.env.SENTRY_AUTH_TOKEN;
if (!token) process.exit(0);

const org = process.env.SENTRY_ORG;
const project = process.env.SENTRY_PROJECT;
let release = process.env.VERCEL_GIT_COMMIT_SHA?.trim() || process.env.SENTRY_RELEASE?.trim();
try {
  release ||= execFileSync("git", ["rev-parse", "HEAD"], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
} catch {}
const dir = path.join(process.cwd(), ".next");
if (!org || !project || !release || !existsSync(dir)) {
  console.warn("[sentry-sourcemaps] skipped: need SENTRY_ORG, SENTRY_PROJECT, a release SHA and a .next dir");
  process.exit(0);
}

function* walk(d) {
  for (const n of readdirSync(d)) {
    const p = path.join(d, n);
    const s = statSync(p);
    if (s.isDirectory()) yield* walk(p);
    else yield p;
  }
}

const cli = (...args) =>
  execFileSync("npx", ["--yes", "-p", "@sentry/cli@^2", "sentry-cli", ...args, "--org", org, "--project", project], {
    stdio: ["ignore", "inherit", "inherit"],
    env: process.env,
    cwd: CWD,
  });

try {
  // The Edge/middleware output (.next/server/edge) is left untouched: injecting code there is exactly
  // what Vercel's Edge validator is sensitive to, and the app reports nothing from Edge.
  const server = path.join(dir, "server");
  const serverDirs = existsSync(server)
    ? readdirSync(server).filter((n) => n !== "edge" && statSync(path.join(server, n)).isDirectory()).map((n) => path.join(server, n))
    : [];
  const targets = [path.join(dir, "static"), ...serverDirs].filter(existsSync);
  cli("releases", "new", release);
  // Debug ids make maps match by id; the release association is the fallback.
  execFileSync("npx", ["--yes", "-p", "@sentry/cli@^2", "sentry-cli", "sourcemaps", "inject", ...targets], { stdio: "inherit", env: process.env, cwd: CWD });
  cli("sourcemaps", "upload", "--release", release, "--url-prefix", "~/_next/static", path.join(dir, "static"));
  for (const d of serverDirs) cli("sourcemaps", "upload", "--release", release, "--url-prefix", `~/.next/server/${path.basename(d)}`, d);
  cli("releases", "finalize", release);
  // Never serve the maps publicly.
  for (const f of walk(path.join(dir, "static"))) if (f.endsWith(".map")) unlinkSync(f);
  console.log(`[sentry-sourcemaps] uploaded maps for release ${release.slice(0, 9)}`);
} catch (e) {
  console.warn("[sentry-sourcemaps] failed (build continues):", e instanceof Error ? e.message.split("\n")[0] : "error");
}
process.exit(0);
