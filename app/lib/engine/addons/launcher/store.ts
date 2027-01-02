/** Where a launch that is under way keeps its notes (token-launch/state.ts): localStorage in the browser, memory elsewhere and where the browser keeps nothing. */
export interface LaunchStore { get(key: string): string | null; /** what another page of this browser has written since this page's own writing was refused: neither of the two copies has all of it */ other?(key: string): string | null; set(key: string, value: string): void; remove(key: string): void }

export const memoryLaunchStore = (): LaunchStore => {
  const m = new Map<string, string>();
  return { get: (k) => m.get(k) ?? null, set: (k, v) => void m.set(k, v), remove: (k) => void m.delete(k) };
};
/** a store of its own: where the browser keeps nothing, what one of them was told the others do not know. A page asks `launchStoreHere` */
export const browserLaunchStore = (): LaunchStore => {
  const mem = memoryLaunchStore(), /** what the browser did not take (it is full, or refuses): there this page's own copy is the newer one. With what the browser had then */ refused = new Map<string, string | null>();
  const ls = (): Storage | null => { try { return typeof window !== "undefined" && typeof window.localStorage?.getItem === "function" ? window.localStorage : null; } catch { return null; } };
  const disk = (k: string): string | null => { try { return ls()?.getItem(k) ?? null; } catch { return null; } };
  return {
    get: (k) => { if (refused.has(k)) return mem.get(k); try { return ls()?.getItem(k) ?? mem.get(k); } catch { return mem.get(k); } },
    set: (k, v) => { mem.set(k, v); try { ls()?.setItem(k, v); refused.delete(k); } catch { refused.set(k, disk(k)); } },
    other: (k) => { const d = refused.has(k) ? disk(k) : null; return d !== refused.get(k) ? d : null; },
    remove: (k) => { mem.remove(k); refused.delete(k); try { ls()?.removeItem(k); } catch { /* ignore */ } },
  };
};

let here: LaunchStore | null = null;
/** the one store of this page: the create page writes its launches there, and whoever asks whether one was begun here looks there, also in a browser that refuses storage */
export const launchStoreHere = (): LaunchStore => (here ??= browserLaunchStore());
