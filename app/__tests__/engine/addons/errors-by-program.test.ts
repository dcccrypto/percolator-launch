import { describe, it, expect } from "vitest";
import { PublicKey } from "@solana/web3.js";
import { addonErrorName, addonErrorNameFor, failingProgramOf, addonForProgram, resolveAddonError, nameCompanionInLine } from "@/lib/engine/addons/errors";
import type { AddonDeployment } from "@/lib/engine/addons/deployment";

const k = (n: number) => new PublicKey(new Uint8Array(32).fill(n));
/** shaped like the head companion clients: FeedRelay and PositionCustody both use 980/981 */
const BANDS = {
  launcher: { ranges: [[900, 919], [1090, 1099], [1130, 1135]] as [number, number][], names: { notAuthorized: 919, late: 1095, late2: 1131 } },
  relay: { ranges: [[960, 979], [980, 981]] as [number, number][], names: { progMismatch: 960, notUpgradeAuth: 980, notPinnable: 981 } },
  custody: { ranges: [[980, 999]] as [number, number][], names: { progMismatch: 980, dexMismatch: 981, notHolder: 982 } },
  btranche: { ranges: [[1060, 1090]] as [number, number][], names: { juniorBelowMin: 1085 } },
  risk: { ranges: [[1020, 1039]] as [number, number][], names: { oiLock: 1029 } },
};
const dep: AddonDeployment = { feedRelay: k(1), custody: { program: k(2) }, launcher: { program: k(3), cfg: k(4) }, bufferTranche: { program: k(5) }, risk: { program: k(7) } };

describe("addon error decoder keyed by program", () => {
  it("980/981 differ for relay and custody", () => {
    expect(resolveAddonError(BANDS, 980, "relay")).toBe("relay.notUpgradeAuth (980)");
    expect(resolveAddonError(BANDS, 980, "custody")).toBe("custody.progMismatch (980)");
    expect(resolveAddonError(BANDS, 981, "relay")).toBe("relay.notPinnable (981)");
    expect(resolveAddonError(BANDS, 981, "custody")).toBe("custody.dexMismatch (981)");
  });
  it("without a program a shared code is explicitly ambiguous", () => {
    expect(resolveAddonError(BANDS, 980)).toBe("ambiguous: relay.notUpgradeAuth | custody.progMismatch (980)");
  });
  it("single-owner codes and non-contiguous ranges resolve; unknown is null", () => {
    expect(resolveAddonError(BANDS, 982)).toBe("custody.notHolder (982)");
    expect(resolveAddonError(BANDS, 1095)).toBe("launcher.late (1095)");
    expect(resolveAddonError(BANDS, 1131)).toBe("launcher.late2 (1131)");
    expect(resolveAddonError(BANDS, 1085)).toBe("btranche.juniorBelowMin (1085)");
    expect(resolveAddonError(BANDS, 1085, "relay")).toBeNull();
    expect(resolveAddonError(BANDS, 104)).toBeNull();
    expect(resolveAddonError(BANDS, 1116)).toBeNull();
  });
  it("shipped addonErrorName: program id given picks the program's own table; none stays ambiguous; old calls keep working", () => {
    expect(addonErrorName(980, k(2).toBase58(), dep)).toBe("custody.progMismatch (980)");
    expect(addonErrorName(980, k(1).toBase58(), dep)).toMatch(/^relay\./);
    expect(addonErrorName(980)).toMatch(/^ambiguous: /);
    expect(addonErrorName(982)).toBe("custody.notHolder (982)");
    expect(addonErrorName(1085)).toBe("btranche.juniorBelowMin (1085)");
    expect(addonErrorName(1077, k(5).toBase58(), dep)).toBe("btranche.dustExit (1077)");
    expect(addonErrorName(1095)).toMatch(/^launcher\./);
    expect(addonErrorName(104)).toBeNull();
  });
  it("program id from the tx error logs", () => {
    const logs = [`Program ${k(1).toBase58()} invoke [1]`, `Program ${k(1).toBase58()} failed: custom program error: 0x3d4`];
    expect(failingProgramOf({ logs })).toBe(k(1).toBase58());
    expect(addonForProgram(dep, k(5).toBase58())).toBe("btranche");
    expect(addonForProgram(dep, k(9).toBase58())).toBeNull();
    expect(addonErrorNameFor({ logs, message: "failed" }, dep)).toMatch(/^relay\./);
    expect(addonErrorNameFor({ logs: [`Program ${k(2).toBase58()} failed: custom program error: 0x3d4`] }, dep)).toBe("custody.progMismatch (980)");
    expect(addonErrorNameFor(new Error("custom program error: 0x3d4"), dep)).toMatch(/^ambiguous: /);
    expect(addonErrorNameFor(new Error("boom"), dep)).toBeNull();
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
  it("relay+980 -> notUpgradeAuth, relay+981 -> notPinnable, custody+980 -> progMismatch, custody+981 -> dexMismatch; a bare code stays ambiguous", () => {
    expect(addonErrorName(980, k(1).toBase58(), dep)).toBe("relay.notUpgradeAuth (980)");
    expect(addonErrorName(981, k(1).toBase58(), dep)).toBe("relay.notPinnable (981)");
    expect(addonErrorName(980, k(2).toBase58(), dep)).toBe("custody.progMismatch (980)");
    expect(addonErrorName(981, k(2).toBase58(), dep)).toBe("custody.dexMismatch (981)");
    expect(addonErrorName(980)).toBe("ambiguous: relay.notUpgradeAuth | custody.progMismatch (980)");
    expect(addonErrorName(981)).toBe("ambiguous: relay.notPinnable | custody.dexMismatch (981)");
  });
});

describe("which program failed: the origin of the error, not a caller that passed it on", () => {
  const id = (n: number) => k(n).toBase58();
  it("a CPI chain logs the inner program's failure first, then every caller with the same code: 980 belongs to the inner program", () => {
    const logs = [`Program ${id(2)} invoke [1]`, `Program ${id(1)} invoke [2]`, `Program ${id(1)} failed: custom program error: 0x3d4`, `Program ${id(2)} failed: custom program error: 0x3d4`];
    const e = { message: "Transaction simulation failed: Error processing Instruction 0: custom program error: 0x3d4", logs };
    expect(failingProgramOf(e)).toBe(id(1));
    expect(addonErrorNameFor(e, dep)).toBe("relay.notUpgradeAuth (980)");
  });
  it("an outer program that returns a code of its own after an inner failure is named for that code", () => {
    // launcher (k3) called a program that failed 0x6b (107) and returned its own 900 (0x384)
    const logs = [`Program ${id(3)} invoke [1]`, `Program ${id(9)} invoke [2]`, `Program ${id(9)} failed: custom program error: 0x6b`, `Program ${id(3)} failed: custom program error: 0x384`];
    const e = { message: "custom program error: 0x384", logs };
    expect(failingProgramOf(e)).toBe(id(3));
    expect(addonErrorNameFor(e, dep)).toMatch(/^launcher\./);
  });
});
