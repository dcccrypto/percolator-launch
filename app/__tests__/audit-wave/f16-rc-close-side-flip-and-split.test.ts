// @vitest-environment node
import { describe, it, expect, beforeEach } from "vitest";
import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY, TransactionInstruction } from "@solana/web3.js";
import { MktOff, companions } from "@percolator/lean";
import { rcCfgBytes, portfolioBytes, marketBytes } from "../engine/addons/rc-bytes";
import type { AddonsContext, AddonFlowDeps } from "@/lib/engine/addons/context";
import { EngineRefusal } from "@/lib/engine/send";
import { closeRcPositionFlow } from "@/lib/engine/addons/views/rc";
import { makePress, PressChanged } from "@/lib/engine/press";

const k = () => Keypair.generate().publicKey, U = 1_000_000n;
const RC = companions.riskController, RXF = companions.riskExitFallback;
const P = { percolator: k(), dex: k(), market: k(), lp: k(), rcProg: k() };
const cfg = k(), owner = k(), account = k(), rec = RC.deriveTakerRec(P.rcProg, cfg, account)[0];
const LONG = 1, SHORT = 2, LAST = 1_000n;

let w: { mine: bigint; mySide: number; covered: bigint; pool: bigint; poolSide: number };
let sent: { sideAtSend: number; qtyAtSend: bigint; ixs: TransactionInstruction[] }[];
let onSend: ((call: number) => void) | null;

const u64 = (b: Buffer, at: number, v: bigint) => { b.writeBigUInt64LE(v, at); };
const leg = (side: number, rawBasis: bigint) => (rawBasis ? [{ market: P.market, marketId: 1n, side, rawBasis }] : []);

const bytesOf = (a: PublicKey): { data: Buffer; owner: PublicKey; lamports: number } | null => {
  const of = (data: Buffer, o: PublicKey) => ({ data, owner: o, lamports: 1_000_000 });
  if (a.equals(cfg)) return of(rcCfgBytes({ ...P, lpPortfolio: P.lp }), P.rcProg);
  if (a.equals(account)) return of(portfolioBytes({ dex: P.dex, owner, capital: 1_000n * U, places: leg(w.mySide, w.mine) }), P.percolator);
  if (a.equals(P.lp)) return of(portfolioBytes({ dex: P.dex, owner: k(), capital: 100_000n * U, places: leg(w.poolSide, w.pool) }), P.percolator);
  if (a.equals(P.market)) {
    const m = marketBytes({ marketId: 1n, dex: P.dex }), oi = 20n * U;
    for (const [o, v] of [[MktOff.markPrice, 100n * U], [MktOff.lastOracleSlot, LAST], [MktOff.maxStaleness, 200n], [MktOff.oiLong, oi], [MktOff.oiShort, oi], [MktOff.rawBasisLong, oi], [MktOff.rawBasisShort, oi]] as const) u64(m, o, v);
    return of(m, P.percolator);
  }
  if (a.equals(rec) && w.covered) {
    const b = Buffer.alloc(RC.REC_SIZE);
    b.writeUInt32LE(0x54524c50, 0); b[5] = w.mySide === LONG ? 1 : 0; u64(b, 8, w.covered);
    cfg.toBuffer().copy(b, 16); account.toBuffer().copy(b, 48);
    return of(b, P.rcProg);
  }
  if (a.equals(SYSVAR_CLOCK_PUBKEY)) { const b = Buffer.alloc(40); u64(b, 0, LAST + 10n); return of(b, k()); }
  return null;
};

const makeDeps = (held: bigint) => {
  let calls = 0;
  const press = makePress(() => ({ wallet: owner.toBase58(), page: "/trade", here: true }), held, true);
  return {
    ctx: {
      conn: {
        getAccountInfo: async (a: PublicKey) => bytesOf(a),
        getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map(bytesOf),
        getProgramAccounts: async () => [],
        getSlot: async () => Number(LAST + 10n),
      },
      lean: { deployment: { programs: { percolator: P.percolator }, dex: P.dex }, accountHint: () => null, findAccount: async () => ({ address: account }), isTransientError: () => false, explainError: () => "x" },
      dep: { risk: { program: P.rcProg } },
    } as unknown as AddonsContext,
    ...press.deps({ publicKey: owner, signTransaction: async (t: any) => t } as any, owner),
    sleep: async () => {},
    sender: async (a: { plan: { instructions: TransactionInstruction[] } }) => {
      calls++;
      if (onSend) onSend(calls);
      sent.push({ sideAtSend: w.mySide, qtyAtSend: w.mine, ixs: a.plan.instructions });
      w.mine = 0n;
      return `sig${sent.length}`;
    },
  } as unknown as AddonFlowDeps;
};

const HANDOFF_CODE = Array.from({ length: 1200 }, (_, i) => i).find((c) => RXF.isHandOffRefusal(c))!;

describe("F16: closeRcPositionFlow ignores position side on retry and skips press.holds in exitWithSplitFallback", () => {
  beforeEach(() => {
    sent = [];
    onSend = null;
    w = { mine: 5n * U, mySide: LONG, covered: 5n * U, pool: 6n * U, poolSide: SHORT };
  });

  it("control: when position size changes from LONG 5 to LONG 3 before stale-price retry, closeRcPositionFlow throws PressChanged", async () => {
    onSend = (call) => {
      if (call === 1) {
        w.mine = 3n * U; // size shrank on another device
        throw new EngineRefusal(106, "stale oracle", "close");
      }
    };
    await expect(closeRcPositionFlow(makeDeps(5n * U), { cfgAddress: cfg, told: true })).rejects.toBeInstanceOf(PressChanged);
    expect(sent).toHaveLength(0);
  });

  it("repro 1: flipping LONG 5 -> SHORT 5 (same rawBasis!) before stale-price retry bypasses legQty check and closes the new SHORT position", async () => {
    onSend = (call) => {
      if (call === 1) {
        // Another device flips LONG 5 -> SHORT 5 (and pool is LONG 6 so exit builds cleanly for SHORT 5)
        w.mySide = SHORT;
        w.poolSide = LONG;
        throw new EngineRefusal(106, "stale oracle", "close");
      }
    };
    // Expected: flipping from LONG 5 to SHORT 5 MUST throw PressChanged, never close the new opposite-side position!
    await expect(closeRcPositionFlow(makeDeps(5n * U), { cfgAddress: cfg, told: true })).rejects.toBeInstanceOf(PressChanged);
    expect(sent).toHaveLength(0);
  });

  it("repro 2: when first close hits a hand-off refusal and enters exitWithSplitFallback, changing/flipping position before fallback is never caught by press.holds", async () => {
    onSend = (call) => {
      if (call === 1) {
        // First close refused with hand-off code; meanwhile another device changes position from LONG 5 -> SHORT 8!
        w.mySide = SHORT;
        w.mine = 8n * U;
        w.covered = 8n * U;
        w.poolSide = LONG;
        w.pool = 10n * U;
        throw new EngineRefusal(HANDOFF_CODE, `handoff ${HANDOFF_CODE}`, "close");
      }
    };
    // Expected: split fallback MUST check press.holds (or signed position unchanged) before sending against a totally different position!
    await expect(closeRcPositionFlow(makeDeps(5n * U), { cfgAddress: cfg, told: true })).rejects.toBeInstanceOf(PressChanged);
    expect(sent).toHaveLength(0);
  });
});
