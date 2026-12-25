// @vitest-environment node
/** A stranger's SetKey on HIS seat that also names the victim's seat (the program takes surplus accounts: SetKey asks for n >= 3) counts as one of the victim's numbers. */
import { expect, it } from "vitest";
import { Ed25519Program, Keypair } from "@solana/web3.js";
import { fillIn, whoUsed } from "@/lib/engine/addons/seat/entry";
import { orderMessage } from "@/lib/engine/addons/seat/orders";
const k = () => Keypair.generate().publicKey, program = k(), victim = k(), stranger = k(), portfolio = k(), P = program.toBase58();
const o = { seat: victim, seq: 9n, qty: 4n, worst: 1n, buys: true, madeSlot: 1n, lastSlot: 2n };
const fill = { meta: { err: null, logMessages: [`Program ${P} invoke [1]`, "Program log: 0xaa, 0x9, 0x7, 0x4, 0x0", `Program ${P} success`] }, transaction: { message: { staticAccountKeys: [Ed25519Program.programId, program, victim], compiledInstructions: [{ programIdIndex: 0, data: Buffer.concat([Buffer.alloc(112), orderMessage(o)]), accountKeyIndexes: [] }, { programIdIndex: 1, data: Buffer.from([14]), accountKeyIndexes: [2] }] } } };
/** SetKey [stranger's seat, rcfg, stranger's wallet, + the victim's seat behind them] */
const junk = { meta: { err: null, logMessages: [`Program ${P} invoke [1]`, `Program ${P} success`] }, transaction: { message: { staticAccountKeys: [k(), program, victim, stranger, k()], compiledInstructions: [{ programIdIndex: 1, data: Buffer.from([12, 0]), accountKeyIndexes: [3, 4, 0, 2] }] } } };
const conn = (junks: number, fillReadable = true) => { const sigs = [...Array.from({ length: junks }, (_, i) => `J${i}`), "FILL"]; return { getSignaturesForAddress: async (_: unknown, x: { limit: number }) => sigs.slice(0, x.limit).map((signature) => ({ signature, slot: 5, err: null })), getTransaction: async (s: string) => (s === "FILL" ? (fillReadable ? fill : null) : junk) } as never; };
it("control: the victim's order filled and is found", async () => { expect(await whoUsed(conn(0), o, program, portfolio, 10n, 5n)).toMatchObject({ sig: "FILL", px: 7n }); });
it("INVARIANT: five of a stranger's SetKeys on top never turn the victim's own fill into 'another device'", async () => { expect(await whoUsed(conn(5), o, program, portfolio, 10n, 5n)).not.toBe("other"); });
it("INVARIANT: one is not enough either while the node cannot give the fill's transaction yet", async () => { expect(await whoUsed(conn(1, false), o, program, portfolio, 10n, 5n)).not.toBe("other"); });
/** The pool's close (op 21) names the victim's seat where the program looks for it. It uses a number only when it marks the seat, and then the program writes a line of its own */
it.each([[true, 1], [false, 0]])("a close by the pool, the program marked the seat: %s -> %i number(s)", async (marked, n) => {
  const t = { meta: { err: null, logMessages: [`Program ${P} invoke [1]`, ...(marked ? ["Program log: 0xab, 0x1, 0x0, 0x0, 0x0"] : []), `Program ${P} success`] }, transaction: { message: { staticAccountKeys: [k(), program, victim, stranger, k()], compiledInstructions: [{ programIdIndex: 1, data: Buffer.from([21]), accountKeyIndexes: [0, 3, 4, 2] }] } } };
  expect(await fillIn({ getTransaction: async () => t } as never, "X", victim, program, portfolio)).toMatchObject({ others: n });
});
