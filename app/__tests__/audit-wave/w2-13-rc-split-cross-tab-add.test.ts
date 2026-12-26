// @vitest-environment node
/**
 * Repro + Control for Idea #20:
 * `closeRcPositionFlow` (`lib/engine/addons/views/rc.ts:518`):
 * `still()` compares `now` against the INITIAL `was` (e.g. LONG 10), NOT against the remaining size
 * after the previous split!
 * If the trader has LONG 10, presses Close, split part 1 closes 6 (leaving LONG 4), and meanwhile
 * another tab opens +3 (bringing the position back up to LONG 7 <= 10), `still()` sees
 * `7 <= 10` -> PASSES, and split part 2 silently closes the newly opened +3 from the other tab!
 */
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
const LONG = 1, LAST = 1_000n;

let w: { mine: bigint; covered: bigint; pool: bigint };
let sentCalls: number;
let onSend: ((call: number) => void) | null;

const u64 = (b: Buffer, at: number, v: bigint) => { b.writeBigUInt64LE(v, at); };
const leg = (side: number, rawBasis: bigint) => (rawBasis ? [{ market: P.market, marketId: 1n, side, rawBasis }] : []);

const bytesOf = (a: PublicKey): { data: Buffer; owner: PublicKey; lamports: number } | null => {
  const of = (data: Buffer, o: PublicKey) => ({ data, owner: o, lamports: 1_000_000 });
  if (a.equals(cfg)) return of(rcCfgBytes({ ...P, lpPortfolio: P.lp }), P.rcProg);
  if (a.equals(account)) return of(portfolioBytes({ dex: P.dex, owner, capital: 1_000n * U, places: leg(LONG, w.mine) }), P.percolator);
  if (a.equals(P.lp)) return of(portfolioBytes({ dex: P.dex, owner: k(), capital: 100_000n * U, places: leg(2, w.pool) }), P.percolator);
  if (a.equals(P.market)) {
    const m = marketBytes({ marketId: 1n, dex: P.dex }), oi = 20n * U;
    for (const [o, v] of [[MktOff.markPrice, 100n * U], [MktOff.lastOracleSlot, LAST], [MktOff.maxStaleness, 200n], [MktOff.oiLong, oi], [MktOff.oiShort, oi], [MktOff.rawBasisLong, oi], [MktOff.rawBasisShort, oi]] as const) u64(m, o, v);
    return of(m, P.percolator);
  }
  if (a.equals(rec) && w.covered) {
    const b = Buffer.alloc(RC.REC_SIZE);
    b.writeUInt32LE(0x54524c50, 0); b[5] = 1; u64(b, 8, w.covered);
    cfg.toBuffer().copy(b, 16); account.toBuffer().copy(b, 48);
    return of(b, P.rcProg);
  }
  if (a.equals(SYSVAR_CLOCK_PUBKEY)) { const b = Buffer.alloc(40); u64(b, 0, LAST + 10n); return of(b, k()); }
  return null;
};

const makeDeps = (held: bigint) => {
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
    sender: async () => {
      sentCalls++;
      if (onSend) onSend(sentCalls);
      return `sig${sentCalls}`;
    },
  } as unknown as AddonFlowDeps;
};

const HANDOFF_CODE = Array.from({ length: 1200 }, (_, i) => i).find((c) => RXF.isHandOffRefusal(c))!;

describe("aw2-13: closeRcPositionFlow split fallback compares against initial `was`, closing a new addition made in another tab", () => {
  beforeEach(() => {
    sentCalls = 0;
    onSend = null;
    w = { mine: 10n * U, covered: 10n * U, pool: 12n * U };
  });

  it("control: if another tab increases position ABOVE initial was (10 -> 12) before split, still() throws PressChanged", async () => {
    onSend = (call) => {
      if (call === 1) {
        w.mine = 12n * U; w.covered = 12n * U;
        throw new EngineRefusal(HANDOFF_CODE, "handoff", "close");
      }
    };
    await expect(closeRcPositionFlow(makeDeps(10n * U), { cfgAddress: cfg, told: true })).rejects.toBeInstanceOf(PressChanged);
    expect(sentCalls).toBe(1);
  });

  it("a part closes at least 2 of 10, another tab adds, 9 are left: less than was pressed for, but not what this close left. Nothing more is sent", async () => {
    onSend = (call) => {
      if (call <= 2) throw new EngineRefusal(HANDOFF_CODE, "handoff", "close"); // the whole close, and the same once more at the start of the parts
      if (call === 3) { w.mine = 9n * U; w.covered = 9n * U; return; }
      w.mine = 0n; w.covered = 0n; // before the fix: the next one took what the other tab had opened as well
    };
    await expect(closeRcPositionFlow(makeDeps(10n * U), { cfgAddress: cfg, told: true })).rejects.toBeInstanceOf(PressChanged);
    expect(sentCalls).toBe(3);
  });
});
