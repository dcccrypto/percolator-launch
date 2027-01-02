// @vitest-environment node
/** The closed dex: known by its address. The app starts on no other: wallets could have accounts of their own there, in several markets, which it knows nothing of. */
import { afterEach, describe, expect, it } from "vitest";
import { Keypair, type Connection, type PublicKey } from "@solana/web3.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { leanDeploymentOf } from "@/lib/engine/lean";
import { NOT_CLOSED, closedDexOf, isClosedDex } from "@/lib/engine/closed-dex";
import { LEAN_GENESIS } from "@/lib/engine/cluster";
import { __setEngineForTest } from "@/lib/engine/config";
import { devnetStackManifest } from "./helpers/rewrite-stack";
import { createEngineAdapter } from "@/lib/engine/loader";

const key = () => Keypair.generate().publicKey, base = { ...JSON.parse(readFileSync(join(__dirname, "fixtures", "manifest.public.json"), "utf8")), coreRules: "rewrite-v1" }, risk = key();
const stack = (dex?: PublicKey) => { const d = leanDeploymentOf(base), programs = { ...base.programs, risk_controller: { id: risk.toBase58() } }; return { m: { ...base, schema: "percolator-lean-stack/1", programs }, d: { ...d, dex: dex ?? closedDexOf(risk, d.programs.percolator, d.quoteMint) } }; };
afterEach(() => __setEngineForTest(null));

describe("the closed dex", () => {
  it("is the one address the controller makes for this Core and this money", () => {
    const { m, d } = stack(); expect(isClosedDex(m, d)).toBe(true);
    expect(isClosedDex(m, { ...d, dex: key() })).toBe(false); expect(isClosedDex(m, { ...d, quoteMint: key() })).toBe(false); expect(isClosedDex(m, { ...d, programs: { ...d.programs, percolator: key() } })).toBe(false);
    expect(isClosedDex({ ...m, programs: { ...m.programs, risk_controller: { id: key().toBase58() } } }, d)).toBe(false); expect(isClosedDex(base, d)).toBe(false);
  });
  it("an open dex is refused at the start", async () => {
    __setEngineForTest("lean");
    const conn = { getGenesisHash: async () => LEAN_GENESIS.devnet } as unknown as Connection, m = devnetStackManifest();
    expect((await createEngineAdapter(conn, m)).kind).toBe("lean");
    await expect(createEngineAdapter(conn, { ...m, dex: key().toBase58() })).rejects.toThrow(NOT_CLOSED);
  });
});
