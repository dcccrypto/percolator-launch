// @vitest-environment node
import { describe, it, expect } from "vitest";
import { Keypair, type Connection } from "@solana/web3.js";
import { closedUnder } from "@/lib/engine/addons/seat/entry";
import { readU64LE } from "@/lib/u64le";
import type { SeatView } from "@/lib/engine/addons/seat/read";

describe("Idea #9b: Single stranger Memo tx mentioning a victim's seat blinds closedUnder (hides liquidation/ADL notice)", () => {
  it("9b-repro: 1 stranger Memo tx after a forced liquidation causes closedUnder() to return null, hiding the liquidation notice", async () => {
    const program = Keypair.generate().publicKey;
    const seatAddr = Keypair.generate().publicKey;
    const portfolio = Keypair.generate().publicKey;
    const meHex = `0x${readU64LE(portfolio.toBytes(), 0).toString(16)}`;
    const liqSig = "LiqSig11111111111111111111111111111111111111";
    const memoSig = "MemoSpam111111111111111111111111111111111111";

    const conn = {
      // Newest first: stranger's 0-lamport Memo tx mentioning seatAddr sits above the real liquidation tx!
      getSignaturesForAddress: async () => [
        { signature: memoSig, slot: 201, err: null },
        { signature: liqSig, slot: 200, err: null },
      ],
      getTransaction: async (sig: string) => {
        if (sig === memoSig) {
          return { meta: { err: null, logMessages: ["Program MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr invoke [1]", "Program log: Memo (len 2): \"hi\"", "Program MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr success"] } };
        }
        return {
          meta: {
            err: null,
            logMessages: [
              `Program ${program.toBase58()} invoke [1]`,
              `Program log: 0xac, 0x1, 0x5f5e100, 0xf4240, ${meHex}`,
              `Program ${program.toBase58()} success`,
            ],
          },
        };
      },
    } as unknown as Pick<Connection, "getTransaction" | "getSignaturesForAddress">;

    const view = { address: seatAddr, seat: { portfolio } } as unknown as Pick<SeatView, "address" | "seat">;
    const res = await closedUnder(conn, program, view);

    // Expected: stranger Memo tx must NOT hide the liquidation notice!
    expect(res).not.toBeNull();
    expect(res?.sig).toBe(liqSig);
  });

  it("9b-control: without a stranger Memo tx in front, closedUnder() detects the liquidation cleanly", async () => {
    const program = Keypair.generate().publicKey;
    const seatAddr = Keypair.generate().publicKey;
    const portfolio = Keypair.generate().publicKey;
    const meHex = `0x${readU64LE(portfolio.toBytes(), 0).toString(16)}`;
    const liqSig = "LiqSig11111111111111111111111111111111111111";

    const conn = {
      getSignaturesForAddress: async () => [{ signature: liqSig, slot: 200, err: null }],
      getTransaction: async () => ({
        meta: {
          err: null,
          logMessages: [
            `Program ${program.toBase58()} invoke [1]`,
            `Program log: 0xac, 0x1, 0x5f5e100, 0xf4240, ${meHex}`,
            `Program ${program.toBase58()} success`,
          ],
        },
      }),
    } as unknown as Pick<Connection, "getTransaction" | "getSignaturesForAddress">;

    const view = { address: seatAddr, seat: { portfolio } } as unknown as Pick<SeatView, "address" | "seat">;
    const res = await closedUnder(conn, program, view);
    expect(res).not.toBeNull();
    expect(res?.sig).toBe(liqSig);
  });
});
