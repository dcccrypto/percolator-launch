// Browser stand-in for the `fs` Node built-in that @percolator/lean's vendored percolator-cli modules import at top level
// (spend-budget.js, secret-file.js: keeper / CLI tooling). The browser path never calls them; if something ever does, it
// fails loudly instead of silently doing nothing. Wired in next.config.ts (turbopack.resolveAlias, browser condition only).
const unavailable = (name: string) => (): never => { throw new Error(`fs.${name} is not available in the browser`); };
export const closeSync = unavailable("closeSync");
export const fchmodSync = unavailable("fchmodSync");
export const openSync = unavailable("openSync");
export const writeFileSync = unavailable("writeFileSync");
export const mkdirSync = unavailable("mkdirSync");
export const readFileSync = unavailable("readFileSync");
export const readdirSync = unavailable("readdirSync");
export const renameSync = unavailable("renameSync");
export const existsSync = unavailable("existsSync");
