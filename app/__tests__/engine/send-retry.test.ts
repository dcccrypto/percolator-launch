// @vitest-environment node
/** The one send with retry (lib/engine/send.ts): a transient refusal is planned and sent again, any other is raised in the adapter's words. */
import { describe, it, expect } from "vitest";
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import type { EngineAdapter, EnginePlan } from "@/lib/engine/types";
import { EngineRefusal, errorCodeOf, sendWithRetry } from "@/lib/engine/send";

const OWNER = Keypair.generate().publicKey;
const plan = async (): Promise<EnginePlan> => ({ label: "withdraw from LP vault", instructions: [new TransactionInstruction({ programId: PublicKey.default, keys: [], data: Buffer.from("x") })], signers: [] });
const adapter = { isTransientError: (c: number | null) => c === 126, explainError: (e: unknown) => `explained ${errorCodeOf(e)}` } as unknown as EngineAdapter;
const base = { adapter, connection: {} as never, wallet: { publicKey: OWNER }, sleep: async () => {} };

describe("sendWithRetry", () => {
  it("re-plans and re-sends on the adapter's transient refusals (126 x2, then lands)", async () => {
    let plans = 0, sends = 0;
    const sender = async () => { sends++; if (sends <= 2) throw new Error("custom program error: 0x7e"); return "sig1"; };
    const r = await sendWithRetry({ ...base, sender: sender as never, plan: async () => { plans++; return plan(); } });
    expect(plans).toBe(3);
    expect(sends).toBe(3);
    expect(r.signature).toBe("sig1");
  });
  it("a non-transient refusal is raised as EngineRefusal with the adapter's explanation; no retry", async () => {
    let sends = 0;
    const sender = async () => { sends++; throw new Error("custom program error: 0x1f5"); };
    const e = await sendWithRetry({ ...base, sender: sender as never, plan }).then(() => null, (x) => x);
    expect(e).toBeInstanceOf(EngineRefusal);
    expect(e.code).toBe(501);
    expect(e.message).toBe("withdraw from LP vault: explained 501");
    expect(sends).toBe(1);
  });
  it("a refusal that never clears gives up after `attempts`, still as EngineRefusal", async () => {
    let sends = 0;
    const sender = async () => { sends++; throw new Error("custom program error: 0x7e"); };
    const e = await sendWithRetry({ ...base, attempts: 3, sender: sender as never, plan }).then(() => null, (x) => x);
    expect(e).toBeInstanceOf(EngineRefusal);
    expect(sends).toBe(3);
  });
  it("errorCodeOf reads hex, JSON and cause-chained errors; null otherwise", () => {
    expect(errorCodeOf(new Error("Transaction simulation failed: custom program error: 0x1f4"))).toBe(500);
    expect(errorCodeOf(new Error('{"InstructionError":[2,{"Custom":126}]}'))).toBe(126);
    expect(errorCodeOf(new Error("outer", { cause: new Error("custom program error: 0x6a") }))).toBe(106);
    expect(errorCodeOf(new Error("blockhash expired"))).toBeNull();
  });
});
