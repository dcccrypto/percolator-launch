/** Where a launch that is under way keeps its notes (token-launch/state.ts): localStorage in the browser, memory elsewhere and where the browser keeps nothing. */
export interface LaunchStore { get(key: string): string | null; set(key: string, value: string): void; remove(key: string): void }

export const memoryLaunchStore = (): LaunchStore => {
  const m = new Map<string, string>();
  return { get: (k) => m.get(k) ?? null, set: (k, v) => void m.set(k, v), remove: (k) => void m.delete(k) };
};
export const browserLaunchStore = (): LaunchStore => {
  const mem = memoryLaunchStore();
  const ls = (): Storage | null => { try { return typeof window !== "undefined" && typeof window.localStorage?.getItem === "function" ? window.localStorage : null; } catch { return null; } };
  return {
    get: (k) => { try { return ls()?.getItem(k) ?? mem.get(k); } catch { return mem.get(k); } },
    set: (k, v) => { mem.set(k, v); try { ls()?.setItem(k, v); } catch { /* quota / private mode: memory copy serves this session */ } },
    remove: (k) => { mem.remove(k); try { ls()?.removeItem(k); } catch { /* ignore */ } },
  };
};
