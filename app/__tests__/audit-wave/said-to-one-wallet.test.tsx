// @vitest-environment happy-dom
/**
 * What a press is told, and that it is still out, belongs to the wallet that pressed: the page stays when the wallet changes. Once for the rule itself (through the seat's own hook: lean-findings/signing), and once over the sources, so that a new panel does not keep such a state for everybody again.
 */
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Keypair, type PublicKey } from "@solana/web3.js";
import { useOfWallet, useOnePress } from "@/hooks/lean/useOfWallet";

const A = Keypair.generate().publicKey, B = Keypair.generate().publicKey;
afterEach(cleanup);

it("the rule: a late answer goes to its own wallet, and the next one may press meanwhile", () => {
  const r = renderHook((p: { w: PublicKey | null }) => ({ said: useOfWallet<string | null>(p.w?.toBase58(), null), one: useOnePress(p.w?.toBase58()) }), { initialProps: { w: A as PublicKey | null } });
  const first = r.result.current; expect(first.one.take()).toBe(true); expect(first.one.take()).toBe(false);
  r.rerender({ w: B }); expect(r.result.current.one.take()).toBe(true);
  act(() => first.said[1]("$3.00 is in your wallet.")); first.one.free();
  expect(r.result.current.said[0]).toBeNull(); expect(r.result.current.one.out()).toBe(true);
  r.rerender({ w: null }); expect(r.result.current.said[0]).toBeNull();
  r.rerender({ w: A }); expect(r.result.current.said[0]).toBe("$3.00 is in your wallet."); expect(r.result.current.one.out()).toBe(false);
});

describe("no file that sends keeps such a state for everybody", () => {
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));
  // useSeat keeps them by wallet AND market, with its own rows (audit-wave/press-02, p1-p2)
  const senders = ["components/lean", "hooks/lean"].flatMap((d) => files(join(process.cwd(), d))).filter((f) => !f.endsWith("useSeat.ts") && /\busePress\(/.test(readFileSync(f, "utf8")) && !f.endsWith("usePress.ts"));
  it("finds them", () => { expect(senders.length).toBeGreaterThanOrEqual(5); });
  it.each(senders)("%s", (f) => {
    const src = readFileSync(f, "utf8");
    expect(src.match(/\[(busy|said|status|statusTx|error|actionError|msg|run), set\w+\] = useState/g) ?? []).toEqual([]);
    expect(src.match(/\b(pressed|inflight) = useRef\(/g) ?? []).toEqual([]);
  });
});
