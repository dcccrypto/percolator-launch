/**
 * Which pools the watch (owners-watch.ts) has paused, for all server instances together: one that starts anew would need an hour of its own to say what the others say already. Kept in the store of the
 * limits where there is one. It is a help and never a reason: without the store, or while it is away, every instance knows what it has seen itself.
 */
import type { Redis } from "@upstash/redis";
import { limitStore } from "@/lib/limit-store";

/** an instance that says nothing for so long is gone */
const FOR_S = 45 * 60;
let store: Redis | null = null;
const at = (): Redis | null => { const url = process.env.UPSTASH_REDIS_REST_URL, token = process.env.UPSTASH_REDIS_REST_TOKEN; return store ??= url && token ? limitStore(url, token) : null; };
const key = (pool: string): string => `lean:pool-held:${pool}`;
/** has another instance paused it, by an hour of its own looks? */
export const heldElsewhere = async (pool: string): Promise<boolean> => { try { return !!(await at()?.get(key(pool))); } catch { return false; } };
export async function sayHeld(pool: string, held: boolean): Promise<void> { try { await (held ? at()?.set(key(pool), 1, { ex: FOR_S }) : at()?.del(key(pool))); } catch { /* the others find out by themselves */ } }
