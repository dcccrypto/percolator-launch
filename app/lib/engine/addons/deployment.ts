/**
 * Add-on deployment manifest: where OUR companion programs live next to Toly's Lean stack (public keys only).
 * The base Lean manifest (Core / Dex / markets / maker) stays `@percolator/lean`'s `LeanDeployment`; this adds the
 * companions (launcher, position custody, FeedRelay, RiskController, BufferTranche). Every part is
 * optional: a missing part hides that flow, it never fakes it (see `AddonCapabilities`).
 *
 *   NEXT_PUBLIC_LEAN_ADDONS      inline JSON            NEXT_PUBLIC_LEAN_ADDONS_URL   same JSON over HTTP
 */
import { PublicKey } from "@solana/web3.js";
import { leanDeploymentInline, leanDeploymentUrl } from "../config";
import { assertManifestCluster, leanCluster, type LeanCluster } from "../cluster";
import { assertAddonPin } from "../pin";

/** the manifest ~/leanmig/e2e/stack writes (stack-up.sh): one json for SDK, keeper, indexer and app */
export const STACK_SCHEMA = "percolator-lean-stack/1";

/** a Pyth sponsored push feed (shard 0): PDA of [u16 shard, feedId] under the push program */
export interface PythFeed { feedId: string; pda: PublicKey; bump: number; shard: number }

export interface AddonDeployment {
  /** Launcher program + its canonical LauncherCfg (the only cfg whose markets the app labels "Percolator launcher") and its FeedRegistry (v7+ cfg) */
  launcher?: { program: PublicKey; cfg: PublicKey; feedRegistry?: PublicKey };
  /** FeedRelay program (oracle class 1: price + premium funding) */
  feedRelay?: PublicKey;
  /** the FeedRelay root PDA ["frrt"] (v2+ relays register their sources in it; InitRelay / Crank take it) */
  relayRoot?: PublicKey;
  /** BetaGate: set when the launcher cfg pins a gate (then every launchMarket needs a permit); absent = no gate */
  betaGate?: { program?: PublicKey; cfg: PublicKey };
  /** Pyth push program + the sponsored feeds a creator can pick (symbol -> feed) */
  pyth?: { pushProgram: PublicKey; receiver?: PublicKey; feeds: Record<string, PythFeed> };
  /** PositionCustody program (its config PDA is derived: ["pccf"]) */
  custody?: { program: PublicKey };
  /** RiskController program; cfgs are discovered per market (memcmp market) unless listed */
  risk?: { program: PublicKey; cfgs?: PublicKey[] };
  /** BufferTranche program (stakers deposit into a market's buffer through it); its tranches are discovered on chain (gPA over the 480 B cfgs) and each is verified against this deployment. `pins` = the cluster pins singleton, when the manifest lists it (informational: the client derives it itself) */
  /** `deposits`: the tranches the app takes deposits into (the deployment's own, `markets.<SYM>.tranche`); absent = every verified one (a local stack without any). */
  bufferTranche?: { program: PublicKey; pins?: PublicKey; deposits?: PublicKey[] };
  /** PushFeed: prices of tokens without a Pyth feed. `set` = its pusher set, `registrar` = who may halt such a market's relay (never its creator). Absent = only the deployment's own markets */
  pushFeed?: { program: PublicKey; set: PublicKey; registrar?: PublicKey };
  /** the three price servers that fill signed orders against the pools (lib/engine/addons/seat); absent = orders go through the wallet */
  orderServers?: string[];
  /** LongTailVault program, when the stack deploys it. The Lean app has NO flow for it (its security review is not accepted): the manifest entry only makes the app say so. */
  longTailVault?: { program: PublicKey };
}

export interface AddonCapabilities {
  createMarket: boolean; // launcher
  custody: boolean; // position NFTs
  funding: boolean; // FeedRelay funding display
  leverageLimits: boolean; // RiskController display
  bufferTranche: boolean; // BufferTranche staker panel: needs the launcher too (a tranche is verified against its program)
  tokenMarkets: boolean; // anybody launches a market on a token: PushFeed + launcher + relay + risk controller
  longTailVaultListed: boolean; // the manifest lists LongTailVault: the app shows "not available" (never a flow)
}

const pk = (v: unknown, what: string): PublicKey => {
  if (typeof v !== "string") throw new Error(`add-on manifest: ${what} must be a base58 string`);
  try { return new PublicKey(v); } catch { throw new Error(`add-on manifest: ${what} is not a valid public key`); }
};
const opt = <T,>(v: unknown, f: (x: Record<string, unknown>) => T): T | undefined =>
  v === undefined || v === null ? undefined : f(v as Record<string, unknown>);

export const isStackManifest = (json: unknown): boolean =>
  !!json && typeof json === "object" && typeof (json as { schema?: unknown }).schema === "string" && (json as { schema: string }).schema.startsWith("percolator-lean-stack/");

type Rec = Record<string, unknown>;
const rec = (v: unknown, what: string): Rec => { if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(`stack manifest: ${what} must be an object`); return v as Rec; };
const progId = (programs: Rec, name: string): PublicKey | undefined => (programs[name] == null ? undefined : pk(rec(programs[name], `programs.${name}`).id, `programs.${name}.id`));
const single = (singletons: Rec, name: string): PublicKey | undefined => (singletons[name] == null ? undefined : pk(singletons[name], `singletons.${name}`));

/** three different wss:// addresses (ws:// only on this machine), or none */
export function orderServersOf(v: unknown): string[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.length !== 3 || new Set(v).size !== 3) throw new Error("manifest: orderServers must be three different addresses");
  return v.map((u) => {
    let x: URL; try { x = new URL(String(u)); } catch { throw new Error("manifest: orderServers must be addresses"); }
    if (x.protocol !== "wss:" && !(x.protocol === "ws:" && ["127.0.0.1", "localhost"].includes(x.hostname))) throw new Error("manifest: orderServers must be wss:// addresses");
    return x.href;
  });
}

/** Our add-ons from a stack manifest (schema percolator-lean-stack/1): programs.<name>.id, singletons, pythFeeds. Only the schema major is checked; unknown keys are ignored. */
export function addonDeploymentFromStack(json: unknown): AddonDeployment {
  const j = rec(json, "manifest");
  if (j.schema !== STACK_SCHEMA) throw new Error(`stack manifest: schema "${String(j.schema)}" is not "${STACK_SCHEMA}"`);
  const programs = rec(j.programs, "programs"), singletons = rec(j.singletons ?? {}, "singletons");
  const launcher = progId(programs, "launcher"), relay = progId(programs, "feed_relay"), risk = progId(programs, "risk_controller"), custody = progId(programs, "position_custody");
  const btranche = progId(programs, "buffer_tranche"), ltv = progId(programs, "long_tail_vault"), push = progId(programs, "push_feed"), pushSet = single(singletons, "pushSet");
  const ownTranches = Object.entries(rec(j.markets ?? {}, "markets")).flatMap(([sym, m]) => { const t = m && typeof m === "object" ? (m as Rec).tranche : undefined; return t == null ? [] : [pk(t, `markets.${sym}.tranche`)]; });
  const gateCfg = single(singletons, "betaGateCfg"), gateProg = progId(programs, "betagate");
  let pyth: AddonDeployment["pyth"];
  if (j.pythFeeds && typeof j.pythFeeds === "object") {
    const feeds: Record<string, PythFeed> = {};
    for (const [sym, f] of Object.entries(j.pythFeeds as Rec)) {
      const x = rec(f, `pythFeeds.${sym}`);
      if (typeof x.feedId !== "string" || !/^[0-9a-f]{64}$/i.test(x.feedId)) throw new Error(`stack manifest: pythFeeds.${sym}.feedId must be 64 hex chars`);
      feeds[sym] = { feedId: x.feedId.toLowerCase(), pda: pk(x.pda, `pythFeeds.${sym}.pda`), bump: Number(x.bump), shard: Number(x.shard ?? 0) };
    }
    pyth = { pushProgram: pk(j.pythPushProgram, "pythPushProgram"), receiver: j.pythReceiver == null ? undefined : pk(j.pythReceiver, "pythReceiver"), feeds };
  }
  return {
    // a launcher program whose canonical cfg is not listed yet is off (never a flow on an unknown cfg); a malformed one is refused
    launcher: launcher && singletons.launcherCfg != null ? { program: launcher, cfg: pk(singletons.launcherCfg, "singletons.launcherCfg"), feedRegistry: single(singletons, "launcherFeedRegistry") } : undefined,
    feedRelay: relay, relayRoot: single(singletons, "relayRoot"),
    betaGate: gateCfg ? { program: gateProg, cfg: gateCfg } : undefined,
    pyth,
    custody: custody ? { program: custody } : undefined,
    risk: risk ? { program: risk } : undefined,
    bufferTranche: btranche ? { program: btranche, pins: single(singletons, "btranchePins"), deposits: j.network === "local" && !ownTranches.length ? undefined : ownTranches } : undefined,
    longTailVault: ltv ? { program: ltv } : undefined,
    pushFeed: push && pushSet ? { program: push, set: pushSet, registrar: single(singletons, "relayRegistrar") } : undefined,
    orderServers: orderServersOf(j.orderServers),
  };
}

/**
 * The base Lean manifest out of a stack manifest: `deploymentFromManifest` of @percolator/lean reads the stack manifest as it is
 * (`programs.<name>.id`, dex, mint, markets, maker), so this only checks the schema. A `legacy` block is never read.
 */
export function leanManifestFromStack(json: unknown): Rec {
  const j = rec(json, "manifest");
  if (j.schema !== STACK_SCHEMA) throw new Error(`stack manifest: schema "${String(j.schema)}" is not "${STACK_SCHEMA}"`);
  rec(j.programs, "programs");
  return j;
}

/**
 * The add-on deployment a build may LOAD: any manifest shape (stack or plain add-ons JSON) must be this build's cluster (audit M-2: a plain JSON used to
 * skip the check) and every program id must equal the build's pin (audit M-1, lib/engine/pin.ts; mandatory on mainnet-beta).
 */
export function checkedAddonDeployment(json: unknown, cluster: LeanCluster = leanCluster()): AddonDeployment {
  assertManifestCluster(json, cluster);
  const d = addonDeploymentFromManifest(json);
  assertAddonPin(d, cluster);
  return d;
}

export function addonDeploymentFromManifest(json: unknown): AddonDeployment {
  if (!json || typeof json !== "object") throw new Error("add-on manifest must be an object");
  if (isStackManifest(json)) return addonDeploymentFromStack(json);
  const j = json as Record<string, unknown>;
  return {
    launcher: opt(j.launcher, (x) => ({ program: pk(x.program, "launcher.program"), cfg: pk(x.cfg, "launcher.cfg"), feedRegistry: x.feedRegistry == null ? undefined : pk(x.feedRegistry, "launcher.feedRegistry") })),
    feedRelay: j.feedRelay == null ? undefined : pk(j.feedRelay, "feedRelay"),
    relayRoot: j.relayRoot == null ? undefined : pk(j.relayRoot, "relayRoot"),
    betaGate: opt(j.betaGate, (x) => ({ program: x.program == null ? undefined : pk(x.program, "betaGate.program"), cfg: pk(x.cfg, "betaGate.cfg") })),
    custody: opt(j.custody, (x) => ({ program: pk(x.program, "custody.program") })),
    risk: opt(j.risk, (x) => ({ program: pk(x.program, "risk.program"), cfgs: Array.isArray(x.cfgs) ? x.cfgs.map((c, i) => pk(c, `risk.cfgs[${i}]`)) : undefined })),
    bufferTranche: opt(j.bufferTranche, (x) => ({ program: pk(x.program, "bufferTranche.program"), pins: x.pins == null ? undefined : pk(x.pins, "bufferTranche.pins") })),
    pushFeed: opt(j.pushFeed, (x) => ({ program: pk(x.program, "pushFeed.program"), set: pk(x.set, "pushFeed.set"), registrar: x.registrar == null ? undefined : pk(x.registrar, "pushFeed.registrar") })),
    longTailVault: opt(j.longTailVault, (x) => ({ program: pk(x.program, "longTailVault.program") })),
    orderServers: orderServersOf(j.orderServers),
  };
}

export function addonCapabilities(d: AddonDeployment | null | undefined): AddonCapabilities {
  return {
    createMarket: !!d?.launcher,
    custody: !!d?.custody,
    funding: !!d?.feedRelay || !!d?.launcher,
    leverageLimits: !!d?.risk,
    bufferTranche: !!d?.bufferTranche && !!d?.launcher,
    tokenMarkets: !!d?.pushFeed && !!d.launcher && !!d.feedRelay && !!d.risk,
    longTailVaultListed: !!d?.longTailVault,
  };
}

export const addonsInline = (): string | undefined => process.env.NEXT_PUBLIC_LEAN_ADDONS?.trim() || undefined;
export const addonsUrl = (): string | undefined => process.env.NEXT_PUBLIC_LEAN_ADDONS_URL?.trim() || undefined;

/**
 * null = no add-ons configured (the base Lean journey keeps working).
 * Sources, first that is set: NEXT_PUBLIC_LEAN_ADDONS, NEXT_PUBLIC_LEAN_ADDONS_URL; else the Lean deployment manifest itself
 * (NEXT_PUBLIC_LEAN_DEPLOYMENT / _URL) when it is a stack manifest (one json for the whole stack).
 */
export async function loadAddonDeployment(fetcher: typeof fetch = fetch): Promise<AddonDeployment | null> {
  const get = async (url: string) => {
    const r = await fetcher(url, { cache: "no-store" });
    if (!r.ok) throw new Error(`add-on manifest ${url}: HTTP ${r.status}`);
    return r.json();
  };
  // every shape is checked against this build's cluster and pin (lib/engine/cluster.ts, lib/engine/pin.ts)
  const inline = addonsInline();
  if (inline) return checkedAddonDeployment(JSON.parse(inline));
  const url = addonsUrl();
  if (url) return checkedAddonDeployment(await get(url));
  const leanInline = leanDeploymentInline();
  if (leanInline) { const m = JSON.parse(leanInline); return isStackManifest(m) ? checkedAddonDeployment(m) : null; }
  const leanUrl = leanDeploymentUrl();
  if (leanUrl) { const m = await get(leanUrl); return isStackManifest(m) ? checkedAddonDeployment(m) : null; }
  return null;
}
