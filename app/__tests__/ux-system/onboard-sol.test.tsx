// @vitest-environment happy-dom
/** The line over the order box, when the test money came from the box's own button: it said for up to 30 s that the wallet needs SOL, which had come in the same transaction, and then went away under the finger. */
import { afterEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { SWRConfig } from "swr";
import { Keypair } from "@solana/web3.js";

const h = vi.hoisted(() => ({ usdc: 0n as bigint, lamports: 0, reads: 0, wallet: null as unknown }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ connection: { getBalance: async () => { h.reads++; return h.lamports; } } }),
  useLeanAccount: () => ({ wallet: h.wallet, tokenBalance: h.usdc, refresh: async () => {} }),
  useLeanAppFaucet: () => ({ checked: true, enabled: true, busy: false, msg: null, claim: async () => {} }),
}));
import { LOW_SOL, Onboard } from "@/components/lean/app/start/Onboard";

afterEach(cleanup);
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const page = () => <SWRConfig value={{ provider: () => cache }}><Onboard /></SWRConfig>;
let cache = new Map();

it("money from the order box: SOL is asked for again, and nothing old is said meanwhile", async () => {
  cache = new Map(); Object.assign(h, { usdc: 0n, lamports: 0, reads: 0, wallet: Keypair.generate().publicKey });
  const r = render(page()); await tick(); expect(screen.getByTestId("lean-onboard").textContent).toContain("no test USDC");
  h.usdc = 2_500_000_000n; h.lamports = 6 * LOW_SOL; r.rerender(page()); expect(screen.queryByTestId("lean-onboard")).toBeNull(); await tick(); expect(screen.queryByTestId("lean-onboard")).toBeNull(); expect(h.reads).toBe(2);
});
it("control: money without SOL is still said", async () => {
  cache = new Map(); Object.assign(h, { usdc: 0n, lamports: 0, reads: 0, wallet: Keypair.generate().publicKey });
  const r = render(page()); await tick(); h.usdc = 2_500_000_000n; r.rerender(page()); await tick(); expect(screen.getByTestId("lean-onboard").textContent).toContain("needs a little devnet SOL");
});
