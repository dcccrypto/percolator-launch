/**
 * The last market list this browser was given, for LOOKING at when reads are refused. It is the server's public page file (snapshot.ts) and nothing else: no key, balance or position of a
 * wallet is ever in it. Nothing is read from it for a send: it is shown by first-look.ts, on a connection that never asks the network.
 */
import { parseSnapshot, type Snapshot } from "./snapshot";

export const KEPT_KEY = "percolator.lean.lastList.v1";
/** a copy older than this is not shown any more */
export const KEEP_MS = 24 * 3_600_000;
/** a newer file replaces the copy when it is this much newer: the file is large and a visitor's page gets one every 15 s */
export const KEEP_EVERY_MS = 30_000;

export interface Kept { snap: Snapshot; /** this device's time at which its reads were made */ at: number }

const storage = (): Storage | null => { try { return typeof window === "undefined" ? null : window.localStorage ?? null; } catch { return null; } };
let lastAt: number | null = null;

/** a file without a market that trades says nothing worth keeping, and one with holes may not hold the whole list */
export const worthKeeping = (snap: Snapshot): boolean => !snap.partial && !!snap.heads && Object.keys(snap.heads).length > 0;

/** `at`: this device's time at which the reads of `snap` were made */
export function keepFile(snap: Snapshot, at: number): void {
  const s = storage();
  if (!s || !worthKeeping(snap) || !Number.isFinite(at)) return;
  if (lastAt !== null && at - lastAt < KEEP_EVERY_MS && s.getItem(KEPT_KEY) !== null) return;
  try {
    const had = keptFile();
    if (had && at - had.at < KEEP_EVERY_MS) { lastAt = had.at; return; }
    s.setItem(KEPT_KEY, JSON.stringify({ v: 1, at, snap }));
    lastAt = at;
  } catch { /* full or blocked storage: the page works as it did */ }
}

export function keptFile(now: number = Date.now()): Kept | null {
  const s = storage(); if (!s) return null;
  try {
    const j = JSON.parse(s.getItem(KEPT_KEY) ?? "null") as { v?: unknown; at?: unknown; snap?: unknown } | null;
    const snap = j && j.v === 1 ? parseSnapshot(j.snap) : null;
    return snap && typeof j!.at === "number" && now - j!.at < KEEP_MS ? { snap, at: Math.min(j!.at, now) } : null;
  } catch { return null; }
}

/** test seam */
export function __resetKeptForTest(): void { lastAt = null; }
