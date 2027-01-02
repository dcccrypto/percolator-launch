/**
 * Pools that WE let in by name although one owner can empty them (Khubair, 28 Dec, for PENGU). The token AND the pool have to be here. Nobody can ask for a place on this list, and no setting makes one:
 * it is changed by a commit. It passes the owner rule only, for a new feed and for the pause of a running one: depth, age, price and everything else are judged as for any other token.
 * Only where the money is test money: a build for any other cluster than devnet has no such pool.
 */
import { isDevnetCluster } from "@/lib/engine/cluster";

const DEVNET: Readonly<Record<string, readonly string[]>> = {
  // PENGU: Orca against SOL, PumpSwap against SOL. One multisig holds most of both
  "2zMMhcVQEXDtdE6vsFS7S7D5oUodfJHE8vd1gnBouauv": ["FAqh648xeeaTqL7du49sztp9nfj5PjRQrfvaMccyd9cz", "9qKxzRejsV6Bp2zkefXWCbGvg61c3hHei7ShXJ4FythA"],
  // CARDS: live devnet market (9y4P...) on Raydium CLMM HnhpJ... (stays 2.0/1.2); kept open on devnet only so #4238 does not pause a live market
  "CARDSccUMFKoPRZxt5vt3ksUbxEFEcnZ3H2pd3dKxYjp": ["HnhpJPJgBG2KwniMTNW8cVBHvk1hFog3RC3kjnyc23tD"],
  // NEET: live devnet markets (CM2u... etc.); PumpSwap 5wNu5... is 100/100 burnt, second Raydium CLMM 4AnR1... is 47/0; kept open on devnet only so #4238 does not pause live markets
  "Ce2gx9KGXJ6C9Mp5b5x1sn9Mg87JwEbrQby4Zqo3pump": ["4AnR1SU1eF2YMadkdkXoQqdf5Hc368nforDGbCiDTVw7"],
};
/** all of them, on this build's cluster */
export const namedPools = (): Readonly<Record<string, readonly string[]>> => (isDevnetCluster() ? DEVNET : {});
export const byName = (mint: string, pool: string): boolean => { const all = namedPools(); return Object.hasOwn(all, mint) && all[mint]!.includes(pool); };
