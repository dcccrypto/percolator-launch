// @vitest-environment node
/**
 * J10: busyFeeBpsFromBytes (pure) answers exactly what readFreshBusyFeeBps (the serial reader) answers on the same mocked chain:
 * absent growth record -> 0n, undecodable -> null, unreadable LP -> null, and the same rate for a real growth market. Also
 * busyFeeFromSnapshot (snapshot -> the same pure call).
 * Kills: any drift between the split-out pure function and the reader (e.g. absent -> null, undecodable -> 0n, guard null vs undefined).
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PublicKey } from "@solana/web3.js";
import { pinV22, modeFixtures } from "../../helpers/v22-fixtures";
import { growthRecordPresence } from "@/lib/v21/growth-market";

const LP_PK = new PublicKey(new Uint8Array(32).fill(61));
vi.mock("@/lib/limits/lp-discovery", async (orig) => ({
  ...((await orig()) as Record<string, unknown>),
  resolveLpAccounts: vi.fn(async () => ({ lpPortfolio: LP_PK })),
}));

import { busyFeeBpsFromBytes, readFreshBusyFeeBps } from "@/lib/v22/fresh-busy-fee";
import { busyFeeFromSnapshot, type TradeSnapshot } from "@/lib/v22/trade-snapshot";

pinV22();

const FX = join(__dirname, "..", "..", "fixtures", "v22-growth");
const load = (f: string) => new Uint8Array(Buffer.from((JSON.parse(readFileSync(join(FX, f), "utf8")) as { data: string }).data, "base64"));
const GROWTH_MARKET = load("chillhouse-t.market.json");
const GROWTH_LP = load("chillhouse-t.lp.json");
const NO_GROWTH_MARKET = modeFixtures().market;

const prog = new PublicKey(new Uint8Array(32).fill(5));
const mkt = new PublicKey(new Uint8Array(32).fill(6));
const info = (d: Uint8Array) => ({ data: Buffer.from(d) });

function chain(market: Uint8Array | null, lp: Uint8Array | null, guard: Uint8Array | null, slot = 512_137_100) {
  return {
    getAccountInfo: vi.fn(async () => (market ? info(market) : null)),
    getMultipleAccountsInfo: vi.fn(async (keys: PublicKey[]) => keys.map((k) => (k.equals(LP_PK) ? (lp ? info(lp) : null) : guard ? { ...info(guard), owner: prog } : null))),
    getSlot: vi.fn(async () => slot),
  };
}
const GUARDS = [
  { direction: "long" as const, takerEffQ: 0n, sizeQ: 1_000n },
  { direction: "short" as const, takerEffQ: 0n, sizeQ: 1_000n },
  { direction: "long" as const, takerEffQ: 0n, sizeQ: 10_000_000_000n },
  { direction: "short" as const, takerEffQ: 0n, sizeQ: 10_000_000_000n },
  { direction: "long" as const, takerEffQ: -5_000n, sizeQ: 80_000_000_000n },
];

/** The pure function fed what the reader fed it: market bytes, the LP, the guard (undefined = not read), the slot. */
function pure(market: Uint8Array, lp: Uint8Array | null, guard: Uint8Array | null, g: (typeof GUARDS)[number], slot = 512_137_100) {
  return busyFeeBpsFromBytes({
    programId: prog, market: mkt, raw: market, lpPk: LP_PK, lpInfo: lp ? info(lp) : null,
    guardInfo: guard ? ({ ...info(guard), owner: prog } as never) : null, slot: BigInt(slot), g,
  });
}

describe("busyFeeBpsFromBytes == readFreshBusyFeeBps on the same chain", () => {
  it("fixtures are what the tests claim: a growth record present / absent", () => {
    expect(growthRecordPresence(GROWTH_MARKET)).toBe("present");
    expect(growthRecordPresence(NO_GROWTH_MARKET)).toBe("absent");
  });
  it("no growth record: both 0n", async () => {
    for (const g of GUARDS) {
      expect(await readFreshBusyFeeBps(chain(NO_GROWTH_MARKET, GROWTH_LP, null) as never, prog, mkt, g)).toBe(0n);
      expect(pure(NO_GROWTH_MARKET, null, null, g)).toBe(0n);
    }
  });
  it("undecodable growth record (truncated market): both null", async () => {
    const truncated = GROWTH_MARKET.slice(0, 2_000);
    expect(growthRecordPresence(truncated)).toBe("undecodable");
    for (const g of GUARDS) {
      expect(await readFreshBusyFeeBps(chain(truncated, GROWTH_LP, null) as never, prog, mkt, g)).toBeNull();
      expect(pure(truncated, GROWTH_LP, null, g)).toBeNull();
    }
  });
  it("growth market, LP unreadable (missing / garbage): both null", async () => {
    const g = GUARDS[0];
    expect(await readFreshBusyFeeBps(chain(GROWTH_MARKET, null, null) as never, prog, mkt, g)).toBeNull();
    expect(pure(GROWTH_MARKET, null, null, g)).toBeNull();
    const garbage = new Uint8Array(40);
    expect(await readFreshBusyFeeBps(chain(GROWTH_MARKET, garbage, null) as never, prog, mkt, g)).toBe(pure(GROWTH_MARKET, garbage, null, g));
    expect(pure(GROWTH_MARKET, garbage, null, g)).toBeNull();
  });
  it("growth market with a real LP: same answer for every order shape, guard absent (and the answer is a number, not a refusal)", async () => {
    const answers: Array<bigint | null> = [];
    for (const g of GUARDS) {
      const serial = await readFreshBusyFeeBps(chain(GROWTH_MARKET, GROWTH_LP, null) as never, prog, mkt, g);
      expect(pure(GROWTH_MARKET, GROWTH_LP, null, g)).toBe(serial);
      answers.push(serial);
    }
    expect(answers.every((a) => a !== null)).toBe(true);
  });
  it("busyFeeFromSnapshot = the pure call on the snapshot's bytes (busyLp, guard null vs not read, slot)", async () => {
    const snap = (o: Partial<TradeSnapshot>): TradeSnapshot => ({
      keys: { programId: prog, market: mkt, taker: LP_PK, lp: LP_PK, matcherCtx: LP_PK, busyLp: LP_PK }, slot: 512_137_100n, startedAt: 1, at: 2,
      market: GROWTH_MARKET, taker: null, lp: GROWTH_LP, matcherCtx: null, guard: null, busyLp: GROWTH_LP, ...o,
    });
    for (const g of GUARDS) {
      const serial = await readFreshBusyFeeBps(chain(GROWTH_MARKET, GROWTH_LP, null) as never, prog, mkt, g);
      expect(busyFeeFromSnapshot(snap({}), g)).toBe(serial);
      expect(busyFeeFromSnapshot(snap({ market: NO_GROWTH_MARKET }), g)).toBe(0n);
      expect(busyFeeFromSnapshot(snap({ busyLp: null }), g)).toBeNull(); // LP not in the snapshot: unknown, never a guess
      expect(busyFeeFromSnapshot(snap({ market: GROWTH_MARKET.slice(0, 2_000) }), g)).toBeNull();
    }
  });
});
