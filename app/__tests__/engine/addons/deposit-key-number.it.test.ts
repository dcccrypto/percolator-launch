// @vitest-environment node
/** rw-release4268-1231-r1, R4: a deposit that also writes this browser's key takes one order number on the real programs; the page's note must not read that as its order. */
import { describe, expect, it } from "vitest";
import { Keypair } from "@solana/web3.js";
import { createAssociatedTokenAccountIdempotentInstruction, createTransferInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { companions } from "@percolator/lean";
import { depositSaid } from "@/lib/engine/addons/seat/deposit-note";
import { planEnter } from "@/lib/engine/addons/seat/plans";
import { SDK, U, realWorld, sitDown } from "./real-world";

describe.skipIf(!SDK)("Deposit and long on a seat that is there already, on the real programs", () => {
  for (const newKey of [false, true]) it(`the wallet's transaction ${newKey ? "also allows this browser: one number is taken, and it is not read as an order" : "carries money only: no number is taken"}`, async () => {
    const s = await realWorld(), { w, x, wallet, conn, ctx } = s, po = companions.poolOrders;
    await sitDown(s, 1_000n * U, 0n);
    const mint = ctx.lean.deployment.quoteMint, ata = getAssociatedTokenAddressSync(mint, wallet.publicKey), src = w.tokenAccount(wallet.publicKey, 500n * U);
    w.send([createAssociatedTokenAccountIdempotentInstruction(wallet.publicKey, ata, wallet.publicKey, mint), createTransferInstruction(src, ata, wallet.publicKey, 500n * U)], [wallet]).must();
    const read = async () => { const seat = (await po.readSeat(conn, x.keys, wallet.publicKey))!; return { seat, capital: w.portfolio(seat.portfolio).capital as bigint }; };
    const a = await read(), plan = await planEnter({ ctx, pool: x.keys as never, wallet: wallet.publicKey, amount: 100n * U, ...(newKey ? { key: Keypair.generate().publicKey } : {}) });
    w.send(plan.instructions, [wallet, ...plan.signers]).must();
    const b = await read(), took = plan.takesNumber ? (1 as const) : undefined;
    expect(b.seat.seq - a.seat.seq).toBe(newKey ? 1n : 0n);
    expect(took).toBe(newKey ? 1 : undefined);
    expect(depositSaid({ by: "before", buys: true, amount: `${100n * U}`, capital: `${a.capital}`, seq: `${a.seat.seq}`, at: Date.now(), ...(took ? { took } : {}) }, { capital: b.capital, seq: b.seat.seq }, true, Date.now(), true)).toBe("in");
    // rw-release4268-1231-r2, S2: the same seat read by a note whose own transaction is not confirmed is not this deposit's doing
    expect(depositSaid({ by: "before", buys: true, amount: `${100n * U}`, capital: `${a.capital}`, seq: `${a.seat.seq}`, at: Date.now(), ...(took ? { took } : {}) }, { capital: b.capital, seq: b.seat.seq }, true)).not.toBe("in");
  }, 60_000);
});
