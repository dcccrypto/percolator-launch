// @vitest-environment node
/** The notes of launches in this browser: each has the only keys of its launch, so a new launch pushes none out, and an answer that does not show a market yet takes none away. */
import { beforeEach, expect, it, vi } from "vitest";
import { Keypair, type PublicKey } from "@solana/web3.js";
const h = vi.hoisted(() => ({ read: {} as Record<string, unknown> }));
vi.mock("@/lib/engine/addons/token-launch/state", async (o) => ({ ...(await o<object>()), readTokenLaunch: async (_c: unknown, _w: unknown, record: PublicKey) => h.read[record.toBase58()] ?? { stage: "market", buffered: true } }));
vi.mock("@/lib/engine/addons/launcher/reads", async (o) => ({ ...(await o<object>()), ourCfgs: async (c: { dep: { launcher: { cfg: PublicKey; older: PublicKey[] } } }) => [c.dep.launcher.cfg, ...c.dep.launcher.older] }));
import { unfinishedHere } from "@/lib/engine/addons/token-launch/flow";
import { MISSING_MS, keepPending, pendingLaunches, type PendingLaunch } from "@/lib/engine/addons/token-launch/state";

const k = () => Keypair.generate().publicKey, cfg = k(), older = k(), me = k();
let m: Map<string, string>, clock: number; const store = { get: (x: string) => m.get(x) ?? null, set: (x: string, v: string) => void m.set(x, v), remove: (x: string) => void m.delete(x) };
const ctx = { conn: { getBlockHeight: async () => 1_000 }, dep: { launcher: { cfg, older: [older], program: k() } }, lean: {} } as never;
const note = (symbol: string): PendingLaunch => ({ record: k().toBase58(), market: k().toBase58(), mint: k().toBase58(), symbol, relay: Array<number>(32).fill(7), at: 1, until: 5_000 });
const kept = () => pendingLaunches(store, [cfg, older], me).map((p) => p.symbol), look = () => unfinishedHere({ ctx, store, creator: me, now: () => clock }), stands = (p: PendingLaunch, s: object) => { h.read[p.record] = s; };
const GONE = { stage: "closed", missing: true, buffered: false };
beforeEach(() => { m = new Map(); clock = 1_000_000; h.read = {}; });

it("the eleventh launch, and the thirtieth, push none out", () => {
  const all = Array.from({ length: 30 }, (_, i) => `T${i}`); for (const s of all) keepPending(store, cfg, me, note(s)); expect(kept()).toEqual([...all].reverse());
});
it("an answer without the market: the launch is not listed, its note stays, and the next good answer has it again", async () => {
  const p = note("A"); keepPending(store, older, me, p); stands(p, GONE); for (let i = 0; i < 5; i++) { expect(await look()).toEqual([]); clock += 60_000; } expect(kept()).toEqual(["A"]);
  stands(p, { stage: "market", buffered: true }); expect((await look()).map((x) => x.launch.symbol)).toEqual(["A"]); expect(pendingLaunches(store, older, me)).toEqual([p]); // as it was, where it was
  stands(p, GONE); clock += MISSING_MS; await look(); expect(kept()).toEqual(["A"]); // the wait began anew
});
it("a market that no answer shows for ten minutes is gone, and its note with it; the others stay in their order", async () => {
  const [a, b, c] = ["A", "B", "C"].map(note) as [PendingLaunch, PendingLaunch, PendingLaunch]; for (const p of [c, b, a]) keepPending(store, cfg, me, p); stands(b, GONE);
  await look(); expect(kept()).toEqual(["A", "B", "C"]); clock += MISSING_MS - 1; await look(); expect(kept()).toEqual(["A", "B", "C"]); clock += 1; await look(); expect(kept()).toEqual(["A", "C"]);
});
it("with the clock set back meanwhile the wait begins again", async () => {
  const p = note("A"); keepPending(store, cfg, me, p); stands(p, GONE); await look(); clock -= 500_000; await look(); clock += MISSING_MS - 1; await look(); expect(kept()).toEqual(["A"]); clock += 1; await look(); expect(kept()).toEqual([]);
});
it("a market that the answer shows as ended, with nothing of the creator's in it, takes its note along at once; with the stake in it the note stays", async () => {
  const p = note("A"), q = note("B"); keepPending(store, cfg, me, p); keepPending(store, cfg, me, q); stands(p, { stage: "closed", buffered: false }); stands(q, { stage: "closed", buffered: true, missing: true }); await look(); clock += 2 * MISSING_MS; await look(); expect(kept()).toEqual(["B"]);
});
