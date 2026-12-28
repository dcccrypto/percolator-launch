import { describe, it, expect } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { addonErrorName, failingProgramOf, addonForProgram, nameCompanionInLine } from "@/lib/engine/addons/errors";
import type { AddonDeployment } from "@/lib/engine/addons/deployment";

const k = (n: number) => new PublicKey(new Uint8Array(32).fill(n));
/** how context.ts names a thrown error: the failing program from its logs, then that program's own table */
const named = (code: number, e: unknown) => addonErrorName(code, failingProgramOf(e) ?? undefined, dep);
const dep: AddonDeployment = { feedRelay: k(1), launcher: { program: k(3), cfg: k(4) }, risk: { program: k(7) } };

describe("addon error decoder keyed by program", () => {
  it("shipped addonErrorName: program id given picks the program's own table; codes of programs the app does not use are not named", () => {
    expect(addonErrorName(980, k(1).toBase58(), dep)).toBe("relay.notUpgradeAuth (980)");
    expect(addonErrorName(980)).toBe("relay.notUpgradeAuth (980)");
    expect(addonErrorName(984)).toBe("relay.noPool (984)"); expect(addonErrorName(985)).toBeNull(); // past the relay's band (960-984): 984 came with c51
    expect(addonErrorName(1085)).toBeNull();
    expect(addonErrorName(1095)).toMatch(/^launcher\./);
    expect(addonErrorName(104)).toBeNull();
    expect(addonErrorName(1029)).toMatch(/^risk\./);
    expect(addonErrorName(1029, k(1).toBase58(), dep)).toBeNull(); // the relay has no such code
    expect(addonErrorName(1116)).toBeNull();
  });
  it("program id from the tx error logs", () => {
    const logs = [`Program ${k(1).toBase58()} invoke [1]`, `Program ${k(1).toBase58()} failed: custom program error: 0x3d4`];
    expect(failingProgramOf({ logs })).toBe(k(1).toBase58());
    expect(addonForProgram(dep, k(7).toBase58())).toBe("risk");
    expect(addonForProgram(dep, k(9).toBase58())).toBeNull();
    expect(named(980, { logs, message: "failed" })).toMatch(/^relay\./);
    expect(named(900, { logs: [`Program ${k(3).toBase58()} failed: custom program error: 0x384`] })).toMatch(/^launcher\./);
    expect(named(980, new Error("custom program error: 0x3d4"))).toBe("relay.notUpgradeAuth (980)");
  });
});

describe("a refusal line names the companion program, not its truncated id", () => {
  it("replaces the id the base adapter printed with the companion's name (FeedRelay refused a stale price: the line read 'BAxYmTYc… refused: adapter.feedStale (300)')", () => {
    const id = k(1).toBase58();
    expect(nameCompanionInLine(`update price and funding: ${id.slice(0, 8)}… refused: adapter.feedStale (300)`, id, dep)).toBe("update price and funding: FeedRelay refused: adapter.feedStale (300)");
    expect(nameCompanionInLine(`x: ${k(7).toBase58().slice(0, 8)}… refused: y`, k(7).toBase58(), dep)).toBe("x: RiskController refused: y");
  });
  it("leaves a line alone when the program is not a companion of this deployment or the id is absent", () => {
    expect(nameCompanionInLine("x: core refused: insufficientFunds (108)", undefined, dep)).toBe("x: core refused: insufficientFunds (108)");
    expect(nameCompanionInLine(`x: ${k(9).toBase58().slice(0, 8)}… refused: y`, k(9).toBase58(), dep)).toBe(`x: ${k(9).toBase58().slice(0, 8)}… refused: y`);
  });
});


describe("the shipped (re-vendored) name tables", () => {
  it("relay+980 -> notUpgradeAuth, relay+981 -> notPinnable, with or without the program id", () => {
    expect(addonErrorName(980, k(1).toBase58(), dep)).toBe("relay.notUpgradeAuth (980)");
    expect(addonErrorName(981, k(1).toBase58(), dep)).toBe("relay.notPinnable (981)");
    expect(addonErrorName(981)).toBe("relay.notPinnable (981)");
  });
});

describe("which program failed: the origin of the error, not a caller that passed it on", () => {
  const id = (n: number) => k(n).toBase58();
  it("a CPI chain logs the inner program's failure first, then every caller with the same code: 980 belongs to the inner program", () => {
    const logs = [`Program ${id(2)} invoke [1]`, `Program ${id(1)} invoke [2]`, `Program ${id(1)} failed: custom program error: 0x3d4`, `Program ${id(2)} failed: custom program error: 0x3d4`];
    const e = { message: "Transaction simulation failed: Error processing Instruction 0: custom program error: 0x3d4", logs };
    expect(failingProgramOf(e)).toBe(id(1));
    expect(named(980, e)).toBe("relay.notUpgradeAuth (980)");
  });
  it("an outer program that returns a code of its own after an inner failure is named for that code", () => {
    // launcher (k3) called a program that failed 0x6b (107) and returned its own 900 (0x384)
    const logs = [`Program ${id(3)} invoke [1]`, `Program ${id(9)} invoke [2]`, `Program ${id(9)} failed: custom program error: 0x6b`, `Program ${id(3)} failed: custom program error: 0x384`];
    const e = { message: "custom program error: 0x384", logs };
    expect(failingProgramOf(e)).toBe(id(3));
    expect(named(900, e)).toMatch(/^launcher\./);
  });
  it("a program that writes such a line into its own log is not believed: only the runtime's own line counts", () => {
    const real = k(1).toBase58(), forged = k(3).toBase58();
    expect(failingProgramOf({ logs: [`Program log: Program ${forged} failed: custom program error: 0x391`, `Program ${real} failed: custom program error: 0x391`] })).toBe(real);
  });
});
