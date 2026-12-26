// @vitest-environment node
/** aw9-stack-1226: a new launcher config (the one with four parts of the fee) made every market launched before it a stranger: no pool, no seat, no close button, no earnings. Real programs. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@solana/web3.js";
import { __forgetEntriesForTest } from "@/lib/engine/addons/seat/entry";
import { __clearProofsForTest, discoverRiskCfg } from "@/lib/engine/addons/views/rc";
import { readMarketItems } from "@/lib/engine/addons/views/read";
import { invalidateReads } from "@/lib/engine/poll";
import { SDK, U, realWorld, sitDown } from "../engine/addons/real-world";

afterEach(() => { __forgetEntriesForTest(); __clearProofsForTest(); invalidateReads(); vi.restoreAllMocks(); });
describe.skipIf(!SDK)("a market launched under the config before", () => {
  it("keeps its pool, its creator and the seat of who trades there; without the older config in the manifest it is lost (control)", async () => {
    const s = await realWorld("verified", 100n * U), l = s.ctx.dep.launcher!, me = s.wallet.publicKey; await sitDown(s, 100n * U, U, true);
    const read = async (launcher: object) => { invalidateReads(); __clearProofsForTest(); const ctx = { ...s.ctx, dep: { ...s.ctx.dep, launcher } } as typeof s.ctx; return { it: (await readMarketItems(ctx, me)).find((x) => x.address.equals(s.x.market)), rc: await discoverRiskCfg(ctx, s.x.market) }; };
    const was = await read(l), now = await read({ ...l, cfg: Keypair.generate().publicKey, older: [l.cfg] }), lost = await read({ ...l, cfg: Keypair.generate().publicKey });
    expect(was.it?.trading?.stage).toBe("ready"); expect(was.it?.seat?.account.positions[0]?.side).toBe("long");
    expect([now.it?.trading?.stage, String(now.it?.creator), String(now.it?.riskCfg), now.it?.seat?.account.positions[0]?.side, String(now.rc?.address)]).toEqual(["ready", String(was.it!.creator), String(was.it!.riskCfg), "long", String(was.rc!.address)]);
    expect([lost.it?.riskCfg ?? null, lost.rc]).toEqual([null, null]);
  }, 90_000);
});
