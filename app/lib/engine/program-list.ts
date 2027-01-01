/**
 * What /developers says of each program and where its source is. The ids are not here: they come from the deployment config.
 * A source link is made from the hash that the config gives for the deployed program: BUILDS names the commit of percolator-lean whose records hold that hash
 * (engine-side: Percolator/Verify/TypedCertifiedIndex.lean; add-ons: companions/ci/rw-elfs.sha256). A hash that is not here gets no link: after a program update a row is added.
 * Only our public repositories, and Toly's that we build on.
 */
const LEAN = "https://github.com/dcccrypto/percolator-lean";
export const ADDONS_BRANCH = "rw/launch";
/** Toly's commit that our engine builds start from */
const TOLY_BASE = "78333d06";
const ENGINE = "0a696c46", ADDONS = "9306a045";
export const BUILDS: Record<string, string> = {
  "905cf26507644ffd24f839e3cec3c146711e820343cd65a7ed5d6fd9949727ea": ENGINE, // percolator
  "51208560e6885952cf21046446ed3ea68bff462ad888ee1e8c9c1e94d367587e": ENGINE, // oracle_adapter
  "93d033e7fd219c386f15534156644795fe4ffd83cf1fd1fdee65f585dfcc866c": ENGINE, // reward_module
  "16eca38d2aa3af631403843891e19db3b5f96661ac42001b67f7ced58bd59898": ENGINE, // insurance_module
  "034f6545c924ad90d0b814487cdcbaf87975618d6d8ba8273e7c760cee81ca65": ENGINE, // propamm
  "8b6cb2c02913fd48fefdf185f7e3dc80c78809932727e9933ee385f241f48041": ADDONS, // feed_relay
  "956022973dd228cf3abb12bb027bcf227620f69845074b46bf332d1c2b1c7730": ADDONS, // launcher
  "b2caba494a366e7289ee564d79badfa54f8b27e20ef02e067e0157900a4d8414": ADDONS, // risk_controller
  "f93d7ae600bceaf63e6f830150be1b9c944dbd6f9ef815efa7451e195eeafa2d": ADDONS, // push_feed
  "e0e3b826ca7d9dfbcf8b0e8454d79362bc88192a68146cb3f0dfbf3f9c09f0b6": ADDONS, // opening_stake
  "21b235e8cc607026ff71a352ac3996f29a3dc82c2dc90782a31bfa6e5e0065df": "196f6e99", // buffer_tranche
};

interface About { title: string; what: string; /** path in percolator-lean */ path: string; /** said after `what` only for this build of it, with a link */ changed?: { sha256: string; words: string; url: string } }
export const PROGRAMS: Record<string, About> = {
  percolator: {
    title: "Engine", what: "Holds the markets, the money and the positions, and settles trades.", path: "Percolator/Core",
    changed: { sha256: "905cf26507644ffd24f839e3cec3c146711e820343cd65a7ed5d6fd9949727ea", words: "Toly's engine with about 65 lines changed.", url: `${LEAN}/compare/${TOLY_BASE}...${ENGINE}` },
  },
  oracle_adapter: { title: "Oracle", what: "Writes a market's price from other price sources. Token markets do not use it.", path: "Percolator/Oracle" },
  reward_module: { title: "Rewards", what: "Runs rounds in which people bid for the fees a market has earned.", path: "Percolator/Reward" },
  insurance_module: { title: "Insurance", what: "Pools that cover a market's losses. People put money in and hold shares.", path: "Percolator/Insurance" },
  propamm: { title: "Vault pricing", what: "Quotes a price and a size to trades matched against a pool.", path: "Percolator/PropAmm.lean" },
  feed_relay: { title: "Token price relay", what: "Passes a token's price into its market, and can stop it.", path: "companions/Companions/FeedRelay.lean" },
  launcher: { title: "Launcher", what: "Makes a market in one step and splits its trade fees.", path: "companions/Companions/Launcher.lean" },
  risk_controller: { title: "Leverage", what: "The market's own pool takes the other side of trades, with limits that follow its money.", path: "companions/Companions/RiskController.lean" },
  buffer_tranche: { title: "Creator's first-loss stake", what: "Puts a creator's money first in line for losses. This site does not use it.", path: "companions/Companions/BufferTranche.lean" },
  push_feed: { title: "Token price feed", what: "Where token markets get their price: price servers post it, and it counts when enough of them agree.", path: "companions/Companions/PushFeed.lean" },
  opening_stake: { title: "Opening stake", what: "Holds the creator's opening stake until the market ends, or their public notice has run out and nobody holds a position against it.", path: "companions/Companions/OpeningStake.lean" },
};

/** a name as the deployment config or the adapter writes it (`push_feed`, `pushFeed`) */
export const programKey = (name: string): string => name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
/** null: a program this list does not know, or a build whose source is not on record */
export function sourceUrl(name: string, sha256: unknown): string | null {
  const p = PROGRAMS[programKey(name)], ref = typeof sha256 === "string" && Object.hasOwn(BUILDS, sha256) ? BUILDS[sha256] : null;
  return p && ref ? `${LEAN}/${p.path.endsWith(".lean") ? "blob" : "tree"}/${ref}/${p.path}` : null;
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
