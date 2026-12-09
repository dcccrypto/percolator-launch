// @vitest-environment node
/**
 * LT-1 follow-up (council r2): a user CLOSE on a pinned market needs the spot proof, so a 150 on a close never says "Closing still works";
 * a 150 on an open keeps its copy; 104 on a close says it resumes shortly and liquidation protection applies; a cached pin hit expires
 * after 60 s; a close on a known-pinned market is never built without the tail.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { __setDevnetV22ForTest } from "@/lib/v22/flag";
import { resolveDevnetProgramIds } from "@/lib/program-ids";
import { resolveUserMessage } from "@/lib/limits/user-message";
import { humanizeError } from "@/lib/errorMessages";
import { SPOT_GATE_COPY } from "@/lib/v22/lev-guard-copy";
import { SPOT_PIN_HIT_TTL_MS, SpotProofUnavailableError, depthSourcePda, dropSpotProofTail, fetchSpotProofTail, resetSpotGateCache } from "@/lib/v22/spot-gate";

const k = (): PublicKey => Keypair.generate().publicKey;
const ids = resolveDevnetProgramIds();
const PROG = new PublicKey(ids.wrapper);
const market = k();
const pin = depthSourcePda(PROG, market);
const USDC = k();

function pinInfo(pool: PublicKey) {
  const data = Buffer.alloc(272);
  pool.toBuffer().copy(data, 16 + 64);
  k().toBuffer().copy(data, 16 + 96);
  k().toBuffer().copy(data, 16 + 128);
  USDC.toBuffer().copy(data, 16 + 192);
  data[16 + 244] = 1;
  return { owner: PROG, data, lamports: 1, executable: false };
}
const fail = (code: number) => {
  const e = new Error(`Transaction simulation failed: {"InstructionError":[2,{"Custom":${code}}]}`) as Error & { programId: string | null };
  e.programId = ids.wrapper;
  return e;
};

beforeEach(() => {
  __setDevnetV22ForTest(true);
  resetSpotGateCache();
});
afterEach(() => __setDevnetV22ForTest(null));

describe("150 copy depends on open vs close", () => {
  it("150 on a close (surface or kind) never says 'Closing still works' and gives the retry line", () => {
    for (const ctx of [{ surface: "close" as const }, { surface: "trade" as const, kind: "close" as const }]) {
      const m = resolveUserMessage(fail(150), ctx);
      expect(m.body).not.toMatch(/Closing still works/i);
      expect(m.body).toBe(SPOT_GATE_COPY.proofMissingClose);
      expect(m.title).not.toMatch(/New positions paused/);
    }
  });
  it("150 on an open keeps the old copy", () => {
    expect(resolveUserMessage(fail(150), { surface: "trade" }).body).toBe(SPOT_GATE_COPY.proofMissing);
    expect(resolveUserMessage(fail(150), { surface: "trade", kind: "open" }).body).toMatch(/Closing still works/);
    expect(humanizeError(`custom program error: 0x96\nProgram ${ids.wrapper} failed: custom program error: 0x96`)).toBe(SPOT_GATE_COPY.proofMissing);
  });
  it("104 on a close: not sent, retry shortly, liquidation protection applies; the pool is named only on a pinned market", () => {
    const band = resolveUserMessage(fail(104), { surface: "close", catchUpMs: 6 * 60_000 });
    expect(band.body).toBe(SPOT_GATE_COPY.closeNotSent);
    expect(band.body).not.toMatch(/pool|waiting|resumes shortly/i);
    const pinned = resolveUserMessage(fail(104), { surface: "close", pinned: true });
    expect(pinned.body).toBe(SPOT_GATE_COPY.closeNotSentPool);
    expect(pinned.body).toMatch(/reference pool/);
    expect(pinned.body).toMatch(/this close was not sent/);
    expect(pinned.body).toMatch(/liquidation protection still applies/);
    expect(pinned.body).not.toMatch(/waiting|resumes shortly/i);
  });
});

describe("pin cache TTL, drop, and the known-pinned close rule", () => {
  it("a HIT is refetched after its 60 s TTL, not before", async () => {
    let t = 1_000;
    const poolA = k();
    const c = { getAccountInfo: vi.fn().mockResolvedValue(pinInfo(poolA)) };
    await fetchSpotProofTail(c, PROG, market, () => t);
    t += SPOT_PIN_HIT_TTL_MS - 1;
    await fetchSpotProofTail(c, PROG, market, () => t);
    expect(c.getAccountInfo).toHaveBeenCalledTimes(1);
    t += 2;
    await fetchSpotProofTail(c, PROG, market, () => t);
    expect(c.getAccountInfo).toHaveBeenCalledTimes(2);
    expect(SPOT_PIN_HIT_TTL_MS).toBe(60_000);
  });
  it("dropSpotProofTail forgets one market so the next fetch re-reads the NEW pin", async () => {
    const poolA = k();
    const poolB = k();
    const c = { getAccountInfo: vi.fn().mockResolvedValueOnce(pinInfo(poolA)).mockResolvedValueOnce(pinInfo(poolB)) };
    const a = await fetchSpotProofTail(c, PROG, market);
    expect(a![0]!.pubkey.equals(poolA)).toBe(true);
    dropSpotProofTail(PROG, market);
    const b = await fetchSpotProofTail(c, PROG, market);
    expect(b![0]!.pubkey.equals(poolB)).toBe(true);
    expect(c.getAccountInfo.mock.calls[1]![0].equals(pin)).toBe(true);
  });
  it("a close on a known-pinned market whose refetch fails throws the close copy (never a tail-less null); an open still gets null", async () => {
    let t = 0;
    const ok = { getAccountInfo: vi.fn().mockResolvedValue(pinInfo(k())) };
    await fetchSpotProofTail(ok, PROG, market, () => t);
    t += SPOT_PIN_HIT_TTL_MS + 1;
    const bad = { getAccountInfo: vi.fn().mockRejectedValue(new Error("rpc down")) };
    await expect(fetchSpotProofTail(bad, PROG, market, () => t, { forClose: true })).rejects.toThrow(SPOT_GATE_COPY.proofMissingClose);
    await expect(fetchSpotProofTail(bad, PROG, market, () => t, { forClose: true })).rejects.toBeInstanceOf(SpotProofUnavailableError);
    expect(await fetchSpotProofTail(bad, PROG, market, () => t)).toBeNull();
  });
  it("a close on a market never seen pinned, or seen UNpinned, is unaffected", async () => {
    const bad = { getAccountInfo: vi.fn().mockRejectedValue(new Error("rpc down")) };
    expect(await fetchSpotProofTail(bad, PROG, market, Date.now, { forClose: true })).toBeNull();
    resetSpotGateCache();
    const none = { getAccountInfo: vi.fn().mockResolvedValue(null) };
    expect(await fetchSpotProofTail(none, PROG, market, () => 0, { forClose: true })).toBeNull();
    expect(await fetchSpotProofTail(bad, PROG, market, () => 100_000, { forClose: true })).toBeNull();
  });
});

describe("humanizeError on the close path (what the close modal shows)", () => {
  const raw = (c: number) => fail(c).message + `\nProgram ${ids.wrapper} failed: custom program error: 0x${c.toString(16)}`;
  it("150 with the close context is the close copy; without it the open copy is unchanged", () => {
    expect(humanizeError(raw(150), "close")).toBe(SPOT_GATE_COPY.proofMissingClose);
    expect(humanizeError(raw(150), "close")).not.toMatch(/Closing still works|Refreshing and retrying/);
    expect(humanizeError(raw(150), "trade")).toBe(SPOT_GATE_COPY.proofMissing);
  });
  it("104 with the close context: never waiting/resumes shortly; pool wording only when pinned", () => {
    const band = humanizeError(raw(104), "close");
    const pinned = humanizeError(raw(104), "close", { pinned: true });
    expect(band).toBe(SPOT_GATE_COPY.closeNotSent);
    expect(pinned).toBe(SPOT_GATE_COPY.closeNotSentPool);
    for (const t of [band, pinned]) expect(t).not.toMatch(/waiting|resumes shortly/i);
    expect(band).not.toMatch(/pool/i);
  });
  it("104 on a non-close surface keeps its previous line", () => {
    expect(resolveUserMessage(fail(104), { surface: "any" }).body).toContain(SPOT_GATE_COPY.closeCatchingUpPool);
  });
});
