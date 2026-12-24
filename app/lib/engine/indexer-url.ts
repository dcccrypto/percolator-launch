import { leanCluster, type LeanCluster } from "./cluster";

/** the indexer url of this build; a mainnet-beta build takes https only (a loopback http url excepted), so history is never read in clear */
export function indexerUrl(raw: string | undefined = process.env.NEXT_PUBLIC_LEAN_INDEXER_URL, cluster?: LeanCluster): string | null {
  const u = (raw ?? "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\//.test(u)) return null;
  let c: LeanCluster;
  try { c = cluster ?? leanCluster(); } catch { return null; }
  if (c === "mainnet-beta" && !/^https:\/\//.test(u) && !/^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(u)) return null;
  return u;
}
