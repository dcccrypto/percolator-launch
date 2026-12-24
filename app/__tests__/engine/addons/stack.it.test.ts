// @vitest-environment node
/**
 * Add-on stack gate: Toly's Core ELF and every companion ELF on the local validator hash to the pinned bytes.
 * Run: IT_LABEL=gate IT_PORT=19951 ~/leanmig/work/lean-app-it/addons-stack.sh pnpm vitest run __tests__/engine/addons/stack.it.test.ts
 */
import { describe, it, expect, beforeAll } from "vitest";
import crypto from "node:crypto";
import { PublicKey } from "@solana/web3.js";
import { LEAN_CODE } from "@percolator/lean";
import { enabled, loadStack, type Stack } from "./harness";

const onChainElf = async (s: Stack, prog: PublicKey, len?: number) => {
  const acc = await s.conn.getAccountInfo(prog, "confirmed");
  const pd = await s.conn.getAccountInfo(new PublicKey(acc!.data.subarray(4, 36)), "confirmed");
  const body = pd!.data.subarray(45);
  return len ? body.subarray(0, len) : body;
};
const sha = (b: Uint8Array) => crypto.createHash("sha256").update(b).digest("hex");

describe.skipIf(!enabled)("add-on stack gate", () => {
  let s: Stack;
  beforeAll(() => { s = loadStack(); });

  it("G0 Core on chain == Toly's certified bytes (no Core change)", async () => {
    const want = LEAN_CODE.percolator;
    const elf = await onChainElf(s, new PublicKey(s.leanManifest.percolator), want.len);
    expect(sha(elf)).toBe(want.sha256);
  });

  it("G1 every companion on chain == the pinned ELF in addons-elf/SHA256SUMS", async () => {
    for (const [name, p] of Object.entries(s.programs)) {
      const body = await onChainElf(s, p.programId, p.elfLen);
      const got = sha(body); // programdata may be padded: the ELF is the prefix of known length
      expect(got, name).toBe(p.elfSha256);
    }
  });
});
