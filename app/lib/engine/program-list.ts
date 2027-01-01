/**
 * What /developers says of each program and where its source is. The ids are not here: they come from the deployment config.
 * The engine-side programs are read at the revision the config names (`coreRev`); the add-ons on the branch devnet's builds come from.
 * Only our public repositories, and Toly's that we build on.
 */
const LEAN = "https://github.com/dcccrypto/percolator-lean";
export const ADDONS_BRANCH = "rw/launch";
/** the creator's first-loss layer on devnet is a build from an earlier commit than the branch's head: recorded there with this hash */
const EARLIER: Record<string, string> = { "21b235e8cc607026ff71a352ac3996f29a3dc82c2dc90782a31bfa6e5e0065df": "196f6e99" };

interface About { title: string; what: string; /** path in percolator-lean */ path: string; /** true: part of the engine's build, read at `coreRev` */ core?: true }
export const PROGRAMS: Record<string, About> = {
  percolator: { title: "Engine", what: "Holds the markets, the money and the positions, and settles trades.", path: "Percolator/Core", core: true },
  oracle_adapter: { title: "Oracle", what: "Writes a market's price from its price source.", path: "Percolator/Oracle", core: true },
  reward_module: { title: "Rewards", what: "Runs rounds in which people bid for the fees a market has earned.", path: "Percolator/Reward", core: true },
  insurance_module: { title: "Insurance", what: "Pools that cover a market's losses. People put money in and hold shares.", path: "Percolator/Insurance", core: true },
  propamm: { title: "Vault pricing", what: "Quotes a price and a size to trades matched against a pool.", path: "Percolator/PropAmm.lean", core: true },
  feed_relay: { title: "Price relay", what: "Passes a token's price into its market, and can stop it.", path: "companions/Companions/FeedRelay.lean" },
  launcher: { title: "Launcher", what: "Makes a market in one step and splits its trade fees.", path: "companions/Companions/Launcher.lean" },
  risk_controller: { title: "Leverage", what: "The market's own pool takes the other side of trades, with limits that follow its money.", path: "companions/Companions/RiskController.lean" },
  buffer_tranche: { title: "Creator's first-loss stake", what: "Puts a creator's money first in line for losses. This site does not use it.", path: "companions/Companions/BufferTranche.lean" },
  push_feed: { title: "Price feed", what: "Price servers post a token's price here; it counts when enough of them agree.", path: "companions/Companions/PushFeed.lean" },
  opening_stake: { title: "Opening stake", what: "Holds the creator's opening stake until the market ends, or their public notice has run out and nobody holds a position against it.", path: "companions/Companions/OpeningStake.lean" },
};

/** a name as the deployment config or the adapter writes it (`push_feed`, `pushFeed`) */
export const programKey = (name: string): string => name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
/** null: a program this list does not know, or an engine-side one when the config names no revision */
export function sourceUrl(name: string, o: { coreRev?: unknown; sha256?: unknown }): string | null {
  const key = programKey(name), p = PROGRAMS[key];
  if (!p) return null;
  const ref = p.core ? (typeof o.coreRev === "string" && /^[0-9a-f]{7,40}$/.test(o.coreRev) ? o.coreRev : null) : ((typeof o.sha256 === "string" && EARLIER[o.sha256]) || ADDONS_BRANCH);
  return ref ? `${LEAN}/${p.path.endsWith(".lean") ? "blob" : "tree"}/${ref}/${p.path}` : null;
}

export interface Repo { name: string; what: string; url: string }
/** each link opens what devnet runs: the branch or the commit its build is made from */
export const OUR_REPOS: readonly Repo[] = [
  { name: "percolator-lean", what: "The programs and their proofs.", url: `${LEAN}/tree/${ADDONS_BRANCH}` },
  { name: "percolator-launch", what: "This site.", url: "https://github.com/dcccrypto/percolator-launch/tree/longtail/ux-1226" },
  { name: "percolator-oracle-keeper", what: "The price and keeper robots.", url: "https://github.com/dcccrypto/percolator-oracle-keeper/tree/19e953430d5f4c46f5bcab99daad39ab327c839b" },
  { name: "percolator-indexer", what: "The public data below.", url: "https://github.com/dcccrypto/percolator-indexer/tree/b99be257f8d01a906b7612a1372d67feb861efdd" },
  { name: "percolator-sdk", what: "The TypeScript client this site uses.", url: "https://github.com/dcccrypto/percolator-sdk/tree/5c0a34859f2932f9e60a9ed1b6e28558e86845f9/lean" },
  { name: "percolator-infra", what: "Hosting.", url: "https://github.com/dcccrypto/percolator-infra" },
];
export const BUILT_ON: readonly Repo[] = [
  { name: "aeyakovenko/percolator-lean", what: "Toly's engine, which this is built on.", url: "https://github.com/aeyakovenko/percolator-lean" },
  { name: "aeyakovenko/lean-svm", what: "Toly's compiler from Lean to Solana programs.", url: "https://github.com/aeyakovenko/lean-svm" },
];
export const SDK_URL = OUR_REPOS.find((r) => r.name === "percolator-sdk")!.url;
