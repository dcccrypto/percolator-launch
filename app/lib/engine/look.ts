/**
 * The last market list a page can show while its own reads fail: the newest of the <head> script's file (however old), the copy this browser kept (kept.ts) and the server's file asked
 * for again. It is for looking at: it says nothing about the wallet, and no amount or order is made from it.
 */
import { lookAtFile, type Looked } from "./first-look";
import { KEEP_MS, keptFile } from "./kept";
import { bootFileAnyAge, readsAt, requestFile, type Snapshot } from "./snapshot";

/** `at`: this device's time at which the reads behind the list were made */
export interface Look extends Looked { at: number }

async function lookAt(snap: Snapshot | null, manifest?: unknown): Promise<Look | null> {
  if (!snap) return null;
  const at = readsAt(snap);
  if (Date.now() - at >= KEEP_MS) return null;
  const l = await lookAtFile(snap, manifest);
  return l && l.items.length ? { ...l, at } : null;
}

/** what is here without asking the server: the newest of the <head> script's file and this browser's copy */
export async function lookHere(manifest?: unknown): Promise<Look | null> {
  const kept = keptFile(), boot = await bootFileAnyAge();
  const files = [boot, kept ? { ...kept.snap, seenAt: kept.at } : null].filter((s): s is Snapshot => !!s).sort((a, b) => readsAt(b) - readsAt(a));
  for (const f of files) { const l = await lookAt(f, manifest); if (l) return l; }
  return null;
}

/** this browser's copy alone: for the moment the <head> script's file is still on its way and may never come */
export async function lookKept(manifest?: unknown): Promise<Look | null> {
  const kept = keptFile();
  return kept ? lookAt({ ...kept.snap, seenAt: kept.at }, manifest) : null;
}

/** asks the server for its file again; null = no newer list than `than` */
export async function lookAgain(url: string, than: number, manifest?: unknown): Promise<Look | null> {
  const snap = await requestFile(url);
  return snap && readsAt(snap) > than + 1_000 ? lookAt(snap, manifest) : null;
}
