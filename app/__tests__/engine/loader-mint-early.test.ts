// @vitest-environment node
/** The dollar token is read beside the cluster check and not after it: with a wallet every read is live, and the whole page waited one more round trip for this one number. The network stays its only source */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, type Connection, type PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import { LEAN_GENESIS } from "@/lib/engine/cluster";
import { __setEngineForTest } from "@/lib/engine/config";
import { createEngineAdapter } from "@/lib/engine/loader";
import { devnetStackManifest } from "./helpers/rewrite-stack";

const token = (decimals: number, owner = TOKEN_PROGRAM_ID) => { const data = Buffer.alloc(82); data[44] = decimals; data[45] = 1; return { data, owner, lamports: 1, executable: false }; };
const m = devnetStackManifest() as unknown as { mint: string };
const conn = (genesis: () => Promise<string>, read: (k: PublicKey) => Promise<unknown>) => { const getAccountInfo = vi.fn(read); return { getAccountInfo, c: { getGenesisHash: genesis, getAccountInfo } as unknown as Connection }; };
afterEach(() => __setEngineForTest(null));

describe("the dollar token is read early", () => {
  it("while the cluster check is still out, once; the check still decides", async () => {
    __setEngineForTest("lean"); let genesis!: (g: string) => void; const { c, getAccountInfo } = conn(() => new Promise((r) => { genesis = r; }), async () => token(6)); let built = false; const p = createEngineAdapter(c, m).then((a) => { built = true; return a; });
    await vi.waitFor(() => expect(getAccountInfo).toHaveBeenCalledTimes(1)); expect(getAccountInfo.mock.calls[0]![0].toBase58()).toBe(m.mint); await new Promise((r) => setTimeout(r, 20)); expect(built).toBe(false);
    genesis(LEAN_GENESIS.devnet); const a = await p; expect((await a.info()).quoteDecimals).toBe(6); expect(getAccountInfo).toHaveBeenCalledTimes(1);
    const bad = conn(async () => LEAN_GENESIS["mainnet-beta"], async () => token(6)); await expect(createEngineAdapter(bad.c, m)).rejects.toThrow(/RPC is not devnet/);
  });
  it("it was refused, or there was no such account: asked once more in the usual way, and that answer counts", async () => {
    __setEngineForTest("lean"); for (const first of [async () => { throw new Error("429"); }, async () => null]) { let n = 0; const { c, getAccountInfo } = conn(async () => LEAN_GENESIS.devnet, async () => (n++ ? token(9) : first())); expect((await (await createEngineAdapter(c, m)).info()).quoteDecimals).toBe(9); expect(getAccountInfo).toHaveBeenCalledTimes(2); }
  });
  it("an account that is no token is refused as before", async () => {
    __setEngineForTest("lean"); const { c } = conn(async () => LEAN_GENESIS.devnet, async () => token(6, Keypair.generate().publicKey)); await expect((await createEngineAdapter(c, m)).info()).rejects.toThrow();
  });
});
