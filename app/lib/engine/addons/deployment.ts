/**
 * Add-on deployment manifest: where OUR companion programs live next to Toly's Lean stack (public keys only).
 * The base Lean manifest (Core / Dex / markets / vault) stays `@percolator/lean`'s `LeanDeployment`; this adds the
 * companions of O-LEAN-MIGRATE (launcher, earn tranche, position custody, FeedRelay, RiskController). Every part is
 * optional: a missing part hides that flow, it never fakes it (see `AddonCapabilities`).
 *
 *   NEXT_PUBLIC_LEAN_ADDONS      inline JSON            NEXT_PUBLIC_LEAN_ADDONS_URL   same JSON over HTTP
 */
import { PublicKey } from "@solana/web3.js";

export interface AddonDeployment {
  /** Launcher program + its canonical LauncherCfg (the only cfg whose markets the app labels "Percolator launcher") */
  launcher?: { program: PublicKey; cfg: PublicKey };
  /** FeedRelay program (oracle class 1: price + premium funding) */
  feedRelay?: PublicKey;
  /** Earn senior/junior tranches: one TrancheCfg per vault */
  tranches?: { program: PublicKey; cfg: PublicKey; label?: string }[];
  /** PositionCustody program (its config PDA is derived: ["pccf"]) */
  custody?: { program: PublicKey };
  /** RiskController program; cfgs are discovered per market (memcmp market) unless listed */
  risk?: { program: PublicKey; cfgs?: PublicKey[] };
}

export interface AddonCapabilities {
  createMarket: boolean; // launcher
  earnTranches: boolean; // senior / junior deposit + withdraw
  stake: boolean; // buffer-pool stake (Toly InsuranceModule kind 1): needs the launcher (it pins the pool parameters)
  custody: boolean; // position NFTs
  funding: boolean; // FeedRelay funding display
  leverageLimits: boolean; // RiskController display
}

const pk = (v: unknown, what: string): PublicKey => {
  if (typeof v !== "string") throw new Error(`add-on manifest: ${what} must be a base58 string`);
  try { return new PublicKey(v); } catch { throw new Error(`add-on manifest: ${what} is not a valid public key`); }
};
const opt = <T,>(v: unknown, f: (x: Record<string, unknown>) => T): T | undefined =>
  v === undefined || v === null ? undefined : f(v as Record<string, unknown>);

export function addonDeploymentFromManifest(json: unknown): AddonDeployment {
  if (!json || typeof json !== "object") throw new Error("add-on manifest must be an object");
  const j = json as Record<string, unknown>;
  return {
    launcher: opt(j.launcher, (x) => ({ program: pk(x.program, "launcher.program"), cfg: pk(x.cfg, "launcher.cfg") })),
    feedRelay: j.feedRelay == null ? undefined : pk(j.feedRelay, "feedRelay"),
    tranches: Array.isArray(j.tranches)
      ? j.tranches.map((t: Record<string, unknown>, i) => ({ program: pk(t.program, `tranches[${i}].program`), cfg: pk(t.cfg, `tranches[${i}].cfg`), label: typeof t.label === "string" ? t.label : undefined }))
      : undefined,
    custody: opt(j.custody, (x) => ({ program: pk(x.program, "custody.program") })),
    risk: opt(j.risk, (x) => ({ program: pk(x.program, "risk.program"), cfgs: Array.isArray(x.cfgs) ? x.cfgs.map((c, i) => pk(c, `risk.cfgs[${i}]`)) : undefined })),
  };
}

export function addonCapabilities(d: AddonDeployment | null | undefined): AddonCapabilities {
  return {
    createMarket: !!d?.launcher,
    earnTranches: !!d?.tranches?.length,
    stake: !!d?.launcher,
    custody: !!d?.custody,
    funding: !!d?.feedRelay || !!d?.launcher,
    leverageLimits: !!d?.risk,
  };
}

export const addonsInline = (): string | undefined => process.env.NEXT_PUBLIC_LEAN_ADDONS?.trim() || undefined;
export const addonsUrl = (): string | undefined => process.env.NEXT_PUBLIC_LEAN_ADDONS_URL?.trim() || undefined;

/** null = no add-ons configured (the base Lean journey keeps working) */
export async function loadAddonDeployment(fetcher: typeof fetch = fetch): Promise<AddonDeployment | null> {
  const inline = addonsInline();
  if (inline) return addonDeploymentFromManifest(JSON.parse(inline));
  const url = addonsUrl();
  if (!url) return null;
  const r = await fetcher(url, { cache: "no-store" });
  if (!r.ok) throw new Error(`add-on manifest ${url}: HTTP ${r.status}`);
  return addonDeploymentFromManifest(await r.json());
}
