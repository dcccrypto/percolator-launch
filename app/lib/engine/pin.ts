/**
 * Build-time pin of the on-chain identities a build trusts (audit M-1 / M-2). A manifest is data fetched at runtime (a URL, a CDN, an env
 * var); on its own it says "these are the program ids, the Dex and the quote mint", and `assertManifestCluster` only compares its
 * self-declared network strings. The pin is the second, independent root: a value compiled into the build (NEXT_PUBLIC_LEAN_PIN, inlined by
 * Next at build time), so serving a different manifest cannot swap the programs the wallet signs against.
 *
 *   NEXT_PUBLIC_LEAN_PIN = JSON { "programs": { "percolator", "oracleAdapter", "rewardModule", "insuranceModule", "propAmm": "<base58>" },
 *                                 "dex": "<base58>", "quoteMint": "<base58>" (optional; mainnet default is native USDC),
 *                                 "addons": { "<role>": "<base58>" },
 *                                 "accounts": { "<role>": "<base58>" } }   (programs keys must be one of the five names above)
 *   accounts roles (Toly v2 manifests only): markets.<sym>.{market,adapterCfg,rewardCfg,insPool,bufPool}, pythOracle.markets.<sym>.priceFeedAccount,
 *                                 ammVault.ctx, ammVault.vault.{state,portfolio,authority}. On mainnet-beta every such id the manifest lists must be pinned.
 *   addons roles: launcher.program, launcher.cfg, launcher.feedRegistry, feedRelay, relayRoot,
 *                                 betaGate.program, betaGate.cfg, pyth.pushProgram, pyth.receiver, earn.program, custody.program, risk.program, risk.cfgs.<i>,
 *                                 bufferTranche.program, bufferTranche.pins, tranches.<i>.program, tranches.<i>.cfg, longTailVault.program,
 *                                 pyth.feeds.<SYM>.pda (base58), pyth.feeds.<SYM>.feedId (64 hex chars)
 *
 * mainnet-beta: the pin is MANDATORY and must name the Dex and every Core-side program the manifest lists; every add-on id in the manifest
 * must be pinned and equal; the quote mint must be native USDC unless the pin names another one. devnet / local: the pin is optional; when it
 * is set, everything it names is enforced.
 */
import type { PublicKey } from "@solana/web3.js";
import { ClusterMismatchError, type LeanCluster } from "./cluster";

/** Circle's native USDC on Solana mainnet-beta */
export const MAINNET_USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

export interface LeanPin { programs?: Record<string, string>; dex?: string; quoteMint?: string; addons?: Record<string, string>; accounts?: Record<string, string> }

const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const HEX64 = /^[0-9a-f]{64}$/i;
/** the pyth feed id roles carry a 32-byte hex feed id, not a base58 key */
const isFeedIdRole = (k: string) => /^pyth\.feeds\..+\.feedId$/.test(k);
export const CORE_PROGRAM_NAMES = ["percolator", "oracleAdapter", "rewardModule", "insuranceModule", "propAmm"];
const strMap = (v: unknown, what: string, allowed?: string[]): Record<string, string> | undefined => {
  if (v === undefined) return undefined;
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new ClusterMismatchError(`NEXT_PUBLIC_LEAN_PIN: ${what} must be an object`);
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(v)) {
    if (allowed && !allowed.includes(k)) throw new ClusterMismatchError(`NEXT_PUBLIC_LEAN_PIN: ${what}.${k} is not a known program name (${allowed.join(", ")})`);
    if (what === "addons" && isFeedIdRole(k)) {
      if (typeof x !== "string" || !HEX64.test(x)) throw new ClusterMismatchError(`NEXT_PUBLIC_LEAN_PIN: ${what}.${k} is not a 64-char hex feed id`);
      out[k] = x.toLowerCase();
    } else {
      if (typeof x !== "string" || !B58.test(x)) throw new ClusterMismatchError(`NEXT_PUBLIC_LEAN_PIN: ${what}.${k} is not a base58 public key`);
      out[k] = x;
    }
  }
  return out;
};

/** Parse the pin. null = none configured. A set but malformed pin throws (never silently ignored). */
export function parseLeanPin(raw: string | undefined | null): LeanPin | null {
  if (!raw || !raw.trim()) return null;
  let j: unknown;
  try { j = JSON.parse(raw); } catch { throw new ClusterMismatchError("NEXT_PUBLIC_LEAN_PIN is not valid JSON"); }
  if (!j || typeof j !== "object" || Array.isArray(j)) throw new ClusterMismatchError("NEXT_PUBLIC_LEAN_PIN must be a JSON object");
  const o = j as Record<string, unknown>;
  for (const f of Object.keys(o)) if (!["programs", "dex", "quoteMint", "addons", "accounts"].includes(f)) throw new ClusterMismatchError(`NEXT_PUBLIC_LEAN_PIN: unknown field "${f}"`);
  const one = (f: "dex" | "quoteMint") => { const v = o[f]; if (v === undefined) return undefined; if (typeof v !== "string" || !B58.test(v)) throw new ClusterMismatchError(`NEXT_PUBLIC_LEAN_PIN: ${f} is not a base58 public key`); return v; };
  return { programs: strMap(o.programs, "programs", CORE_PROGRAM_NAMES), dex: one("dex"), quoteMint: one("quoteMint"), addons: strMap(o.addons, "addons"), accounts: strMap(o.accounts, "accounts") };
}

/** the build's pin (the env read must be literal so Next inlines it) */
export const leanPin = (): LeanPin | null => parseLeanPin(process.env.NEXT_PUBLIC_LEAN_PIN);

const same = (a: PublicKey | string | undefined | null, b: string | undefined) => !!a && !!b && (typeof a === "string" ? a : a.toBase58()) === b;

/** The Core-side identities of the deployment (programs, Dex, quote mint) against the pin. Throws ClusterMismatchError. */
export function assertDeploymentPin(d: { programs: object; dex: PublicKey; quoteMint: PublicKey }, cluster: LeanCluster, pin: LeanPin | null = leanPin()): void {
  const mainnet = cluster === "mainnet-beta";
  if (mainnet && !pin) throw new ClusterMismatchError("a mainnet-beta build needs NEXT_PUBLIC_LEAN_PIN (the program ids, Dex and quote mint it trusts): refusing the manifest's own ids");
  if (!pin) return;
  const progs = d.programs as Record<string, PublicKey>;
  const names = Object.keys(progs);
  if (mainnet) {
    if (!pin.dex) throw new ClusterMismatchError("NEXT_PUBLIC_LEAN_PIN names no dex: refusing");
    for (const n of names) if (!pin.programs || !Object.hasOwn(pin.programs, n)) throw new ClusterMismatchError(`NEXT_PUBLIC_LEAN_PIN does not pin program "${n}": refusing`);
  }
  for (const [n, id] of Object.entries(pin.programs ?? {})) {
    if (Object.hasOwn(progs, n) && !same(progs[n], id)) throw new ClusterMismatchError(`the manifest's ${n} program (${progs[n].toBase58()}) is not the pinned one (${id}): refusing`);
  }
  if (pin.dex && !same(d.dex, pin.dex)) throw new ClusterMismatchError(`the manifest's Dex (${d.dex.toBase58()}) is not the pinned one (${pin.dex}): refusing`);
  const wantMint = pin.quoteMint ?? (mainnet ? MAINNET_USDC_MINT : undefined);
  if (wantMint && !same(d.quoteMint, wantMint)) throw new ClusterMismatchError(`the manifest's quote mint (${d.quoteMint.toBase58()}) is not ${pin.quoteMint ? "the pinned one" : "native USDC"} (${wantMint}): refusing`);
}

/** every public key in an add-on deployment, by role (see the header) */
export function addonRoles(d: Record<string, any>): Record<string, string> {
  const out: Record<string, string> = {};
  const put = (role: string, v: unknown) => { if (v && typeof (v as PublicKey).toBase58 === "function") out[role] = (v as PublicKey).toBase58(); };
  put("launcher.program", d.launcher?.program); put("launcher.cfg", d.launcher?.cfg); put("launcher.feedRegistry", d.launcher?.feedRegistry);
  put("feedRelay", d.feedRelay); put("relayRoot", d.relayRoot);
  put("betaGate.program", d.betaGate?.program); put("betaGate.cfg", d.betaGate?.cfg);
  put("pyth.pushProgram", d.pyth?.pushProgram); put("pyth.receiver", d.pyth?.receiver);
  put("earn.program", d.earn?.program); put("custody.program", d.custody?.program); put("risk.program", d.risk?.program);
  (d.risk?.cfgs ?? []).forEach((c: PublicKey, i: number) => put(`risk.cfgs.${i}`, c));
  put("bufferTranche.program", d.bufferTranche?.program); put("bufferTranche.pins", d.bufferTranche?.pins);
  for (const [sym, f] of Object.entries(d.pyth?.feeds ?? {}) as [string, { pda?: PublicKey; feedId?: string }][]) {
    put(`pyth.feeds.${sym}.pda`, f.pda);
    if (typeof f.feedId === "string") out[`pyth.feeds.${sym}.feedId`] = f.feedId.toLowerCase();
  }
  (d.tranches ?? []).forEach((t: { program: PublicKey; cfg: PublicKey }, i: number) => { put(`tranches.${i}.program`, t.program); put(`tranches.${i}.cfg`, t.cfg); });
  put("longTailVault.program", d.longTailVault?.program);
  return out;
}

/** account-level ids of a Toly v2 manifest (as served, by role): markets.<sym>.*, pythOracle.markets.<sym>.priceFeedAccount, ammVault.ctx, ammVault.vault.* */
export function manifestAccountRoles(m: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  const obj = (v: unknown): Record<string, any> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, any>) : {});
  const put = (role: string, v: unknown) => { if (v !== undefined && v !== null && v !== "") out[role] = String(v); };
  const j = obj(m);
  for (const [sym, mk] of Object.entries(obj(j.markets))) for (const f of ["market", "feed", "adapterCfg", "relayCfg", "rewardCfg", "insPool", "bufPool", "riskCfg", "riskLp"]) put(`markets.${sym}.${f}`, obj(mk)[f]);
  // every matcher trade goes against the maker's portfolio at the maker's settings: a swapped one is a swapped counterparty
  const maker = (role: string, v: unknown) => { for (const f of ["portfolio", "ctx"]) put(`${role}.${f}`, obj(v)[f]); };
  maker("maker", j.maker);
  for (const [sym, mk] of Object.entries(obj(j.markets))) maker(`markets.${sym}.maker`, obj(mk).maker);
  for (const [sym, mk] of Object.entries(obj(obj(j.pythOracle).markets))) put(`pythOracle.markets.${sym}.priceFeedAccount`, obj(mk).priceFeedAccount);
  const amm = obj(j.ammVault);
  put("ammVault.ctx", amm.ctx);
  for (const f of ["state", "portfolio", "authority"]) put(`ammVault.vault.${f}`, obj(amm.vault)[f]);
  return out;
}

/** Account-level ids of the served manifest against pin.accounts. mainnet-beta: every listed id must be pinned and equal (stack manifests list none). */
export function assertAccountPin(m: unknown, cluster: LeanCluster, pin: LeanPin | null = leanPin()): void {
  const roles = manifestAccountRoles(m), mainnet = cluster === "mainnet-beta";
  for (const [role, id] of Object.entries(roles)) {
    const want = pin?.accounts?.[role];
    if (!want) { if (mainnet) throw new ClusterMismatchError(`the manifest lists the account ${role} (${id}) and NEXT_PUBLIC_LEAN_PIN does not pin it under "accounts": refusing`); continue; }
    if (want !== id) throw new ClusterMismatchError(`the manifest's ${role} (${id}) is not the pinned one (${want}): refusing`);
  }
}

/** The add-on identities of the deployment against the pin. On mainnet-beta every listed id must be pinned. */
export function assertAddonPin(d: Record<string, any>, cluster: LeanCluster, pin: LeanPin | null = leanPin()): void {
  const roles = addonRoles(d), mainnet = cluster === "mainnet-beta";
  if (!Object.keys(roles).length) return;
  if (mainnet && !pin) throw new ClusterMismatchError("a mainnet-beta build needs NEXT_PUBLIC_LEAN_PIN to pin the add-on programs: refusing the manifest's own ids");
  for (const [role, id] of Object.entries(roles)) {
    const want = pin?.addons?.[role];
    if (!want) { if (mainnet) throw new ClusterMismatchError(`NEXT_PUBLIC_LEAN_PIN does not pin the add-on "${role}" (${id}): refusing`); continue; }
    if (want !== id) throw new ClusterMismatchError(`the manifest's ${role} (${id}) is not the pinned one (${want}): refusing`);
  }
}
