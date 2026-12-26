// @vitest-environment node
/**
 * Repro + Control for aw-app-truth-1225-02:
 * `waysHere` (`lib/engine/addons/seat/way-out.ts:75`) derives `pyth` from `!!it.official`.
 * On any launcher-activated Pyth seat market (`official === undefined`), `waysHere` hides "Finish it myself"
 * during Pyth's valid 12–20 s window (where real `SettleClose` succeeds) and offers it at 25 s (62 slots)
 * AFTER Pyth expiry (where real `SettleClose` fails with `1052`).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { companions } from "@percolator/lean";
import { realWorld, sitDown, SDK, U } from "../engine/addons/real-world";
import { readMarketItems } from "@/lib/engine/addons/views/read";
import { readSeatView } from "@/lib/engine/addons/seat/read";
import { pythPriced, waysHere } from "@/lib/engine/addons/seat/way-out";
import { __clearProofsForTest } from "@/lib/engine/addons/views/rc";
import { invalidateReads } from "@/lib/engine/poll";
import { __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";

const po = companions.poolOrders;
const PRICE = 100n * U;

afterEach(() => {
  __forgetEntriesForTest();
  __clearProofsForTest();
  invalidateReads();
  vi.restoreAllMocks();
});

async function askAndAdvance(slots: bigint) {
  const s = await realWorld("verified", PRICE);
  const { w, x, wallet, ctx } = s;
  const me = wallet.publicKey;
  // Launcher-activated Pyth seat market (not in static base manifest -> official === undefined)
  (ctx.lean.deployment as any).markets = {};
  const acc = await sitDown(s, 100n * U, 1n * U, true);

  const seatAddr = po.deriveSeat(x.keys.program, x.keys.cfg, me)[0];
  w.send([po.askClose(x.keys, { seat: seatAddr, signer: me, qty: po.ALL })], [wallet]).must();

  w.warp(slots);
  w.post(x, PRICE);
  const items = await readMarketItems(ctx, me);
  const item = items.find((it) => it.address.equals(x.market))!;
  const view = (await readSeatView(ctx, x.keys, me))!;
  const rSettle = w.send([
    po.fresh(x.keys, acc),
    po.fresh(x.keys, x.keys.lpPortfolio),
    po.settleClose(x.keys, { seat: seatAddr, portfolio: acc, relayCfg: x.relayCfg, price: x.source }),
  ]);
  return { item, view, slot: w.slot as bigint, settleOk: rSettle.ok, settleCode: rSettle.code };
}

describe.skipIf(!SDK)("aw-app-truth-1225-02: waysHere misclassifies launcher Pyth markets via !!it.official", () => {
  it("REPRO: hides 'finish' when real SettleClose succeeds, offers it after 1052 expiry", async () => {
    const inside = await askAndAdvance(35n); // 14 s: inside Pyth's 12–20 s window
    const expired = await askAndAdvance(62n); // 25 s: past Pyth's 20 s window

    const waysInside = waysHere(inside.view, inside.item, inside.slot);
    const waysExpired = waysHere(expired.view, expired.item, expired.slot);
    console.log("REPRO-02:", {
      itemOfficial: inside.item.official,
      itemMint: inside.item.mint,
      inside35: { realSettleOk: inside.settleOk, steps: waysInside.steps },
      expired62: { realSettleOk: expired.settleOk, realCode: expired.settleCode, steps: waysExpired.steps },
    });

    // Ground truth from certified risk_controller.so:
    expect(inside.settleOk).toBe(true);
    expect(expired.settleOk).toBe(false);
    expect(expired.settleCode).toBe(1052);

    // before the fix: returns [] at 35 slots, ["finish"] at 62 slots!
    expect(waysInside.steps).toContain("finish");
    expect(waysExpired.steps).not.toContain("finish");
    expect(waysExpired.steps).toContain("again");
  }, 90_000);

  it("a token's own market, and one whose state is not read yet", () => {
    expect(pythPriced({ maxMoveBps: 90n }, { official: true })).toBe(false);
    expect(pythPriced({ maxMoveBps: 80n })).toBe(true);
    expect(pythPriced(undefined, { official: true })).toBe(true);
    expect(pythPriced(undefined, {})).toBe(false);
  });
});
