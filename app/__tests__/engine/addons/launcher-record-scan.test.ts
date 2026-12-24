// @vitest-environment node
/** F1: the SDK's per-market MarketRecord scan (3 getProgramAccounts per candidate market) is answered from the rows the list already holds. */
import { describe, it, expect, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { companions } from "@percolator/lean";
import { answerRecordScansFrom } from "@/lib/engine/addons/launcher/reads";

const L = companions.launcher;
const k = () => Keypair.generate().publicKey;
const prog = k(), M1 = k(), M2 = k();
const recBuf = (market: PublicKey) => { const b = Buffer.alloc(L.MARKET_RECORD_SIZE); b.writeUInt32LE(0x524d4c50, 0); market.toBuffer().copy(b, 40); return b; };
const rows = [M1, M2].map((m) => ({ pubkey: k(), account: { owner: prog, data: recBuf(m), lamports: 1, executable: false } }));

describe("answerRecordScansFrom", () => {
  it("findMarketRecord's own scans (all 3 layouts) make no network getProgramAccounts call", async () => {
    const net = vi.fn(async () => { throw new Error("network scan"); });
    const conn = answerRecordScansFrom({ getProgramAccounts: net } as never, prog, rows as never);
    const client = new companions.CompanionClient(conn as never, { programs: { launcher: prog } } as never);
    const hits = await client.findMarketRecord(k()); // unknown market: no record, so nothing after the scans is read
    expect(hits).toEqual([]);
    expect(net).not.toHaveBeenCalled();
  });
  it("returns the record of the asked market for the current layout, nothing for older layouts", async () => {
    const net = vi.fn();
    const conn = answerRecordScansFrom({ getProgramAccounts: net } as never, prog, rows as never) as unknown as { getProgramAccounts: (p: PublicKey, o: unknown) => Promise<unknown[]> };
    const magic = (await import("@/lib/engine/addons/launcher/reads")).RECORD_MAGIC;
    const q = (size: number, m: PublicKey) => conn.getProgramAccounts(prog, { filters: [{ dataSize: size }, { memcmp: { offset: 0, bytes: magic } }, { memcmp: { offset: 40, bytes: m.toBase58() } }] });
    expect((await q(L.MARKET_RECORD_SIZE, M2)).length).toBe(1);
    expect((await q(L.MARKET_RECORD_SIZE, M2))[0]).toBe(rows[1]);
    expect(await q(L.MARKET_RECORD_SIZE_V5, M2)).toEqual([]);
    expect(await q(L.MARKET_RECORD_SIZE, k())).toEqual([]);
    expect(net).not.toHaveBeenCalled();
  });
  it("any other getProgramAccounts call goes to the network unchanged", async () => {
    const net = vi.fn(async () => ["net"]);
    const conn = answerRecordScansFrom({ getProgramAccounts: net } as never, prog, rows as never) as unknown as { getProgramAccounts: (p: PublicKey, o: unknown) => Promise<unknown[]> };
    expect(await conn.getProgramAccounts(k(), { filters: [{ dataSize: L.MARKET_RECORD_SIZE }] })).toEqual(["net"]);
    expect(await conn.getProgramAccounts(prog, { filters: [{ dataSize: 1 }] })).toEqual(["net"]);
    expect(net).toHaveBeenCalledTimes(2);
  });
});
