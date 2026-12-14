// @vitest-environment node
/** Pure / fixture tests for the Earn add-on (no validator): quotes against the vendored model, refusal precedence, error naming, manifest gating. */
import { describe, it, expect } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { quoteDeposit, quoteExit, trancheRef, type TrancheView } from "@/lib/engine/addons/earn/tranche";
import { stakeMarkets } from "@/lib/engine/addons/earn/stake";
import { addonErrorName } from "@/lib/engine/addons/errors";
import { addonCapabilities } from "@/lib/engine/addons/deployment";
import { DEAD, TERR, TRANCHE_CFG_SIZE, parseCfg, model } from "@/lib/engine/addons/vendor/tranche";
import type { AddonsContext } from "@/lib/engine/addons/context";

const usd = (n: number) => BigInt(Math.round(n * 1e6));
const mk = (o: Partial<{ nav: bigint; claim: bigint; S: bigint; J: bigint; minBps: bigint; impaired: boolean }> = {}): TrancheView => {
  const nav = o.nav ?? usd(130), claim = o.claim ?? usd(100), vs = model.seniorVal(nav, claim), vj = model.juniorVal(nav, claim);
  return {
    cfg: { seniorShares: o.S ?? usd(100), juniorShares: o.J ?? usd(30) } as never, ref: { program: PublicKey.default, cfg: PublicKey.default },
    nav, claim, claimSynced: claim, seniorValue: vs, juniorValue: vj, impaired: o.impaired ?? nav < claim, juniorMinBps: o.minBps ?? 2000n,
  } as TrancheView;
};

describe("earn quotes (vendored model)", () => {
  it("a junior deposit mints amount * shares / value; a senior one mints against the claim", () => {
    const v = mk();
    expect(quoteDeposit(v, "junior", usd(15)).shares).toBe(model.mint(usd(15), usd(30), usd(30)));
    expect(quoteDeposit(v, "senior", usd(10)).shares).toBe(model.mint(usd(10), usd(100), usd(100)));
  });
  it("the first deposit of a class loses the dead shares", () => {
    expect(quoteDeposit(mk({ J: 0n }), "junior", usd(10)).shares).toBe(usd(10) - DEAD);
  });
  it("junior value falls with a loss: the same deposit mints more shares", () => {
    const hit = mk({ nav: usd(115) });   // $15 loss on a $30 junior side
    expect(hit.juniorValue).toBe(usd(15));
    expect(quoteDeposit(hit, "junior", usd(15)).shares).toBe(usd(30));
  });
  it("refusals: cover first breached (1007), impaired (1006), zero", () => {
    expect(quoteDeposit(mk(), "senior", usd(100)).refusal?.code).toBe(TERR.coverViolated); // claim 200 needs junior 40 > 30
    expect(quoteDeposit(mk(), "senior", usd(10)).refusal).toBeNull();
    expect(quoteDeposit(mk({ nav: usd(90) }), "junior", usd(1)).refusal?.code).toBe(TERR.impaired);
    expect(quoteDeposit(mk(), "junior", 0n).refusal?.code).toBe(TERR.sharesZero);
  });
  it("an exit pays shares * value / supply; a wiped junior side pays nothing", () => {
    expect(quoteExit(mk(), "senior", usd(50))).toBe(usd(50));
    expect(quoteExit(mk({ nav: usd(100) }), "junior", usd(10))).toBe(0n);
    expect(quoteExit(mk({ S: 0n }), "senior", usd(1))).toBe(0n);
  });
});

describe("earn plumbing", () => {
  it("companion refusals are named by their own tables", () => {
    expect(addonErrorName(TERR.coverViolated)).toBe("tranche.coverViolated (1007)");
    expect(addonErrorName(TERR.delayActive)).toBe("tranche.delayActive (1012)");
  });
  it("a cfg buffer of the wrong size or magic is not a TrancheCfg", () => {
    expect(() => parseCfg(Buffer.alloc(TRANCHE_CFG_SIZE))).toThrow(/not a TrancheCfg/);
    expect(() => parseCfg(Buffer.alloc(10))).toThrow();
  });
  it("without a tranche in the manifest the flow is hidden, not faked", () => {
    const ctx = { dep: {}, conn: null, lean: null } as unknown as AddonsContext;
    expect(addonCapabilities(ctx.dep).earnTranches).toBe(false);
    expect(() => trancheRef(ctx)).toThrow(/no Earn vault/);
    const k = Keypair.generate().publicKey;
    expect(trancheRef({ ...ctx, dep: { tranches: [{ program: k, cfg: k }] } }).cfg.equals(k)).toBe(true);
  });
  it("only markets with a buffer pool are stakeable", () => {
    const pool = Keypair.generate().publicKey, m = Keypair.generate().publicKey;
    const ctx = { lean: { deployment: { markets: {
      A: { symbol: "A", market: m, bufPool: pool, bufCooldownSlots: 0n, bufWithdrawDelaySlots: 300n }, B: { symbol: "B", market: m, bufPool: null, bufCooldownSlots: 0n, bufWithdrawDelaySlots: 0n },
    } } } } as unknown as AddonsContext;
    expect(stakeMarkets(ctx).map((x) => x.symbol)).toEqual(["A"]);
    expect(stakeMarkets(ctx)[0].delaySlots).toBe(300n);
  });
});
