/** Where a launch that is under way keeps its notes (token-launch/state.ts): localStorage in the browser, memory elsewhere and where the browser keeps nothing. */
export interface LaunchStore { get(key: string): string | null; set(key: string, value: string): void; remove(key: string): void }

export const memoryLaunchStore = (): LaunchStore => {
  const m = new Map<string, string>();
  return { get: (k) => m.get(k) ?? null, set: (k, v) => void m.set(k, v), remove: (k) => void m.delete(k) };
};
/** a store of its own: where the browser keeps nothing, what one of them was told the others do not know. A page asks `launchStoreHere` */
export const browserLaunchStore = (): LaunchStore => {
  const mem = memoryLaunchStore(), /** what the browser did not take (it is full, or refuses): there this page's own copy is the newer one */ refused = new Set<string>();
  const ls = (): Storage | null => { try { return typeof window !== "undefined" && typeof window.localStorage?.getItem === "function" ? window.localStorage : null; } catch { return null; } };
  return {
    get: (k) => { if (refused.has(k)) return mem.get(k); try { return ls()?.getItem(k) ?? mem.get(k); } catch { return mem.get(k); } },
    set: (k, v) => { mem.set(k, v); try { ls()?.setItem(k, v); refused.delete(k); } catch { refused.add(k); } },
    remove: (k) => { mem.remove(k); refused.delete(k); try { ls()?.removeItem(k); } catch { /* ignore */ } },
  };
};

let here: LaunchStore | null = null;
/** the one store of this page: the create page writes its launches there, and whoever asks whether one was begun here looks there, also in a browser that refuses storage */
export const launchStoreHere = (): LaunchStore => (here ??= browserLaunchStore());
