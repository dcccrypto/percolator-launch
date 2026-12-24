/**
 * S3-C10 (fix-all 2026-10-18): a `NEXT_PUBLIC_*` variable is inlined into the browser bundle at
 * build time, so an RPC URL carrying an API key (e.g. `https://devnet.helius-rpc.com/?api-key=…`)
 * or a raw `NEXT_PUBLIC_HELIUS_API_KEY` would ship the key to every visitor. The app routes browser
 * RPC through the server-side /api/rpc proxy, so no browser code needs such a key.
 *
 * `stripPublicRpcKeys` is called from next.config.ts BEFORE the bundle is compiled: it removes any
 * offending variable from the build's environment (so it is never inlined) and logs which, by NAME
 * only (never the value). No env is changed anywhere else.
 *
 * Exempt by design: `NEXT_PUBLIC_HELIUS_WS_API_KEY`, the dedicated WS-only key that is meant to be
 * public (PERC-469), and any URL whose key IS that WS key.
 *
 * Pure and dependency-free so next.config.ts can import it.
 */

/** Bare public variables that are an RPC API key by name. */
const FORBIDDEN_PUBLIC_KEYS: readonly string[] = ["NEXT_PUBLIC_HELIUS_API_KEY"];

/**
 * v22dev 10a: any other NEXT_PUBLIC_* whose NAME says it is an RPC provider's key/token (Helius, Triton/rpcpool, QuickNode, Alchemy,
 * Chainstack, OnFinality, Ankr, dRPC, GetBlock, Pyth Hermes (the mainnet price-feed key), or a generic *RPC*_KEY/_TOKEN). Supabase / analytics keys do not match.
 */
const RPC_KEY_NAME = /^NEXT_PUBLIC_(?=.*(HELIUS|TRITON|RPCPOOL|QUICKNODE|QUIKNODE|ALCHEMY|CHAINSTACK|ONFINALITY|ANKR|DRPC|GETBLOCK|RPC|HERMES|PYTH))(?=.*(KEY|TOKEN|SECRET)).*$/;

/**
 * v22dev 10a: RPC providers that carry the key in the URL PATH, not a query param (so `?api-key=` checks miss them):
 * Triton `https://x.rpcpool.com/<token>`, QuickNode `https://x.quiknode.pro/<token>/`, Alchemy `/v2/<key>`, Chainstack
 * `https://x.core.chainstack.com/<token>`, Ankr `/solana_devnet/<key>`, GetBlock `/<token>/`, Helius `/v0/<key>` style.
 */
const PATH_KEY_HOSTS = /(^|\.)(rpcpool\.com|quiknode\.pro|alchemy\.com|chainstack\.com|ankr\.com|getblock\.io|helius-rpc\.com|onfinality\.io|drpc\.org)$/i;
/** A path segment that looks like a credential: 16+ url-safe chars with at least one digit and one letter. */
const TOKEN_SEGMENT = /^(?=.*\d)(?=.*[a-z])[a-z0-9_-]{16,}$/i;

/** Exempt: the WS-only key is public by design. */
const PUBLIC_BY_DESIGN = "NEXT_PUBLIC_HELIUS_WS_API_KEY";

/** Sentry browser DSN: write-only ingest key, public by design (see findPublicRpcKeyLeaks). */
const SENTRY_DSN_NAME = "NEXT_PUBLIC_SENTRY_DSN";
const SENTRY_DSN_RE = /^https:\/\/[0-9a-f]+@o\d+\.ingest(\.[a-z0-9-]+)?\.sentry\.io\/\d+$/i;

const KEY_PARAM = /^(api[-_]?key|apikey)$/i;
/** On a known RPC provider host (PATH_KEY_HOSTS) these query names are a key too (dRPC `dkey`, token-style providers). */
const PROVIDER_KEY_PARAM = /^(dkey|access[-_]?token|auth[-_]?token|token|x-token)$/i;

/** The secret embedded in a URL value (query param or Helius-style path key), or null. */
export function urlEmbeddedKey(value: string): string | null {
  const v = value.trim();
  if (!/^(https?|wss?):\/\//i.test(v)) return null;
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return null;
  }
  const provider = PATH_KEY_HOSTS.test(u.hostname);
  for (const [k, val] of u.searchParams) {
    if ((KEY_PARAM.test(k) || (provider && PROVIDER_KEY_PARAM.test(k))) && val.trim()) return val.trim();
  }
  if (u.username || u.password) return u.password || u.username;
  // v22dev 10a: a provider key carried in the path.
  if (provider) {
    for (const seg of u.pathname.split("/")) if (TOKEN_SEGMENT.test(seg)) return seg;
  }
  return null;
}

/** The first embedded key in a value that may be a comma-separated URL list (e.g. a *_URLS variable), or null. */
function anyEmbeddedKey(value: string): string | null {
  for (const part of value.split(",")) {
    const k = urlEmbeddedKey(part);
    if (k) return k;
  }
  return null;
}

export interface PublicKeyLeak {
  name: string;
  reason: "raw-key" | "url-key";
}

/** Every NEXT_PUBLIC_* variable that would ship an RPC key to the browser (names only). */
export function findPublicRpcKeyLeaks(env: Record<string, string | undefined>): PublicKeyLeak[] {
  const wsKey = (env[PUBLIC_BY_DESIGN] ?? "").trim();
  const leaks: PublicKeyLeak[] = [];
  for (const [name, raw] of Object.entries(env)) {
    if (!name.startsWith("NEXT_PUBLIC_") || name === PUBLIC_BY_DESIGN) continue;
    const value = (raw ?? "").trim();
    if (!value) continue;
    if (FORBIDDEN_PUBLIC_KEYS.includes(name) || RPC_KEY_NAME.test(name)) {
      if (wsKey && value === wsKey) continue;
      leaks.push({ name, reason: "raw-key" });
      continue;
    }
    // A Sentry DSN is `https://<public key>@oNNN.ingest.<region>.sentry.io/<id>`: the public key is
    // write-only ingest and public by design (it ships in every browser SDK). Exempt that exact shape only.
    if (name === SENTRY_DSN_NAME && SENTRY_DSN_RE.test(value)) continue;
    const key = anyEmbeddedKey(value);
    if (key && key !== wsKey) leaks.push({ name, reason: "url-key" });
  }
  return leaks.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Remove every leaking variable from `env` (default process.env) so the build cannot inline it.
 * Returns the names removed. Logs names only.
 */
export function stripPublicRpcKeys(
  env: Record<string, string | undefined> = process.env,
  log: (msg: string) => void = (m) => console.error(m),
): string[] {
  const leaks = findPublicRpcKeyLeaks(env);
  for (const l of leaks) delete env[l.name];
  if (leaks.length > 0) {
    log(
      `[public-env-guard] SECURITY: removed ${leaks.map((l) => `${l.name} (${l.reason})`).join(", ")} ` +
        "from the build: a NEXT_PUBLIC_* RPC key would ship to every browser. Use the server-only " +
        "variables (APP_DEVNET_RPC_URLS / APP_MAINNET_RPC_URLS) behind /api/rpc instead.",
    );
  }
  return leaks.map((l) => l.name);
}
