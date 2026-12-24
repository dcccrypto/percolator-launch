/**
 * GSAP for the chrome every page has (menu, toasts, music player, 404), fetched after the page starts instead of in every route's first load.
 * `run` is called at once when the library is here, else when it arrives; `failed` if it cannot be loaded (show the element without motion).
 * The returned function cancels a call that has not happened yet.
 */
import type gsapType from "gsap";

type Gsap = typeof gsapType;
let lib: Gsap | null = null;
let pending: Promise<Gsap> | null = null;

export function withGsap(run: (gsap: Gsap) => void, failed?: () => void): () => void {
  if (lib) { run(lib); return () => {}; }
  let live = true;
  pending ??= import("gsap").then((m) => (lib = m.default), (e) => { pending = null; throw e; });
  pending.then((g) => { if (live) run(g); }, () => { if (live) failed?.(); });
  return () => { live = false; };
}

/** fetch it now so the first menu tap or toast has no wait */
export const preloadGsap = (): void => { withGsap(() => {}); };
