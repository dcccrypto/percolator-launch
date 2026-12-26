// @vitest-environment node
/** The closed dex: known by its address, no trading account of the wallet's own is looked for or made there, and a seat of another dex is paid out from that dex's vault. */
import { describe, expect, it, vi } from "vitest";
import { Keypair, PublicKey } from "@solana/web3.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LeanAdapter, leanDeploymentOf, memoryHints } from "@/lib/engine/lean";
import { SEATS_ONLY, closedDexOf, isClosedDex } from "@/lib/engine/closed-dex";
import { depositFlow } from "@/lib/engine/flows";
import { inDexOf } from "@/lib/engine/addons/seat/plans";

const key = () => Keypair.generate().publicKey, base = { ...JSON.parse(readFileSync(join(__dirname, "fixtures", "manifest.public.json"), "utf8")), coreRules: "rewrite-v1" }, risk = key();
const stack = (dex?: PublicKey) => { const d = leanDeploymentOf(base), programs = { ...base.programs, risk_controller: { id: risk.toBase58() } }; return { m: { ...base, schema: "percolator-lean-stack/1", programs }, d: { ...d, dex: dex ?? closedDexOf(risk, d.programs.percolator, d.quoteMint) } }; };
const deaf = new Proxy({}, { get: (_t, k) => (k === "then" ? undefined : () => { throw new Error(`read: ${String(k)}`); }) }) as never;

describe("the closed dex", () => {
  it("is the one address the controller makes for this Core and this money", () => {
    const { m, d } = stack(); expect(isClosedDex(m, d)).toBe(true);
    expect(isClosedDex(m, { ...d, dex: key() })).toBe(false); expect(isClosedDex(m, { ...d, quoteMint: key() })).toBe(false); expect(isClosedDex(m, { ...d, programs: { ...d.programs, percolator: key() } })).toBe(false);
    expect(isClosedDex({ ...m, programs: { ...m.programs, risk_controller: { id: key().toBase58() } } }, d)).toBe(false); expect(isClosedDex(base, d)).toBe(false);
  });
  it("no account is looked for (not one request), none is made, and a deposit is refused before anything is read", async () => {
    const a = new LeanAdapter(deaf, stack().d, memoryHints(), true), owner = key();
    a.rememberAccount(owner, key()); expect(await a.findAccount(owner)).toBeNull(); await expect(a.planCreateAccount({ owner })).rejects.toThrow(SEATS_ONLY);
    const sender = vi.fn(); await expect(depositFlow({ adapter: a, connection: deaf, wallet: { publicKey: owner } as never, sender }, 5n)).rejects.toThrow(SEATS_ONLY); expect(sender).not.toHaveBeenCalled();
  });
  it("in an open dex everything is as before: the account is looked for", async () => { const a = new LeanAdapter(deaf, stack(key()).d, memoryHints()); expect(a.seatsOnly).toBe(false); await expect(a.findAccount(key())).rejects.toThrow(/^read: /); });
  it("a seat from another dex is read with that dex, and the page's own context stays as it is", () => {
    const { d } = stack(), lean = new LeanAdapter(deaf, d, memoryHints(), true), ctx = { conn: deaf, lean, dep: {} } as never, old = key();
    expect(inDexOf(ctx, d.dex)).toBe(ctx); const x = inDexOf(ctx, old); expect(x.lean.deployment.dex.equals(old)).toBe(true); expect(x.lean.client.deployment.dex.equals(old)).toBe(true); expect(x.lean.deployment.programs).toBe(d.programs); expect(lean.deployment.dex.equals(d.dex)).toBe(true);
  });
});
