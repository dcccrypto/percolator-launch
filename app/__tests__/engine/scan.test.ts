// @vitest-environment node
/** Lists that come back short without an error (Helius devnet): "not in the list" is not "gone". */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey, type AccountInfo } from "@solana/web3.js";
import { forgetScans, rememberAccount, scanAccounts } from "@/lib/engine/scan";

const prog = Keypair.generate().publicKey, market = Keypair.generate().publicKey;
/** 95 accounts of 40 bytes, the first five of `market` */
let chain: Map<string, AccountInfo<Buffer>>, cut: Set<string>;
const all = [{ dataSize: 40 }], ofMarket = [{ dataSize: 40 }, { memcmp: { offset: 8, bytes: market.toBase58() } }];
const conn = () => ({
  getProgramAccounts: vi.fn(async (_p: PublicKey, c: { filters: typeof ofMarket }) => [...chain].filter(([k, a]) => !cut.has(k) && a.owner.equals(prog) && (c.filters.length < 2 || a.data.subarray(8).equals(market.toBuffer()))).map(([k, account]) => ({ pubkey: new PublicKey(k), account }))),
  getMultipleAccountsInfo: vi.fn(async (ks: PublicKey[]) => ks.map((k) => chain.get(k.toBase58()) ?? null)),
});
const keys = async (c: ReturnType<typeof conn>, f = all) => (await scanAccounts(c as never, prog, f as never)).map((r) => r.pubkey.toBase58()).sort();
beforeEach(() => {
  forgetScans(); cut = new Set(); chain = new Map();
  for (let i = 0; i < 95; i++) { const data = Buffer.alloc(40, i + 1); if (i < 5) market.toBuffer().copy(data, 8); chain.set(Keypair.generate().publicKey.toBase58(), { data, owner: prog, lamports: 1, executable: false }); }
});

describe("a list with accounts cut out", () => {
  it("still gives all of them, with what they hold now, and reads only the missing ones", async () => {
    const c = conn(), every = [...chain.keys()].sort(); expect(await keys(c)).toEqual(every); expect(c.getMultipleAccountsInfo).not.toHaveBeenCalled();
    cut = new Set(every.slice(10, 14)); chain.get(every[10])!.data[39] = 7;
    const rows = await scanAccounts(c as never, prog, all);
    expect(rows.map((r) => r.pubkey.toBase58()).sort()).toEqual(every); expect(rows.find((r) => r.pubkey.toBase58() === every[10])!.account.data[39]).toBe(7);
    expect(c.getMultipleAccountsInfo.mock.calls.map(([k]) => k.length)).toEqual([4]);
  });
  it("one that is closed, or another program's now, is dropped after its own read, and not asked for again", async () => {
    const c = conn(), [a, b, ...rest] = [...chain.keys()]; await keys(c);
    chain.delete(a); chain.set(b, { ...chain.get(b)!, owner: market });
    expect(await keys(c)).toEqual(rest.sort()); await keys(c); expect(c.getMultipleAccountsInfo).toHaveBeenCalledTimes(1);
  });
  it("when that read fails the list fails: nobody is told that something is gone, and the next try has it", async () => {
    const c = conn(), every = await keys(c); cut = new Set([every[0]]); c.getMultipleAccountsInfo.mockRejectedValueOnce(new Error("429"));
    await expect(keys(c)).rejects.toThrow("429"); expect(await keys(c)).toEqual(every);
  });
  it("an account made a moment ago is in the next list although the list the server keeps does not have it yet; one that is not there, or not the program's, is not", async () => {
    const c = conn(), every = [...chain.keys()], [fresh, foreign] = every, gone = Keypair.generate().publicKey; cut = new Set([fresh, foreign]);
    chain.set(foreign, { ...chain.get(foreign)!, owner: market });
    expect(await keys(c)).not.toContain(fresh);
    for (const k of [new PublicKey(fresh), new PublicKey(foreign), gone]) await rememberAccount(c as never, prog, k);
    expect(await keys(c)).toEqual(every.filter((k) => k !== foreign).sort()); expect(await keys(c, ofMarket)).toContain(fresh);
  });
  it("the list of one market knows what the list of all showed", async () => {
    const c = conn(), mine = [...chain.keys()].slice(0, 5).sort(); await keys(c); cut = new Set(mine);
    expect(await keys(c, ofMarket)).toEqual(mine);
  });
});
