// @vitest-environment happy-dom
/** The portfolio's sum right after a stake was withdrawn in full: the stake is left out for a short while. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { Keypair } from "@solana/web3.js";

const h = vi.hoisted(() => ({ stakes: [] as unknown[], pressed: [] as string[], ctx: null as unknown, me: null as unknown }));
vi.mock("@/lib/engine/addons/my-money", () => ({ readBuffers: async () => h.stakes }));
vi.mock("@/lib/engine/addons/views/opening-stake", async (o) => ({ ...(await o<object>()), readHold: async () => "runs", readStand: async () => ({ hold: "runs", later: false }) }));
vi.mock("@/lib/engine/addons/buffer", async (o) => ({ ...(await o<object>()), planLockedTake: async () => { h.pressed.push("take"); return {}; } }));
vi.mock("@/lib/engine/addons/context", async (o) => ({ ...(await o<object>()), runPlan: async (_d: unknown, _l: string, plan: () => Promise<unknown>) => { await plan(); return { signature: "s" }; } }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({}) }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({ useLeanApp: () => ({ addons: { ctx: h.ctx } }), useLeanAccount: () => ({ wallet: h.me, tokenBalance: 0n }) }));
vi.mock("@/components/lean/app/shared", async (o) => ({ ...(await o<object>()), usePositions: () => ({ markets: { items: [] }, rows: [] }), walletUnread: () => false }));
vi.mock("@/components/lean/addons/ClosedSeats", () => ({ useLeft: () => ({ data: { left: [], unread: 0 } }) }));
vi.mock("@/components/lean/addons/CreatorEarnings", () => ({ useEarnings: () => ({ data: new Map() }) }));
import { BufferPanel } from "@/components/lean/addons/BufferPanel";
import { usePortfolio } from "@/hooks/lean/addons/usePortfolio";

const key = () => Keypair.generate().publicKey, wallet = key(), market = key(), U = 1_000_000n, shares = 200n * U;
Object.assign(h, { me: wallet, ctx: { conn: {}, dep: { risk: { program: key() } }, lean: { deployment: { programs: { percolator: key(), insuranceModule: key() }, dex: key() } } } });
const stake = (unlockSlot: bigint) => ({ address: key(), receipt: { shares }, pool: { market, withdrawDelaySlots: 150n, cooldownSlots: 0n, slot: 1_000n, cash: shares, money: shares, pool: { totalShares: shares } }, worth: shares, cooldownUntil: 0n, request: { shares, most: shares, unlockSlot }, lock: { at: "free", end: null, amount: shares } });
const Sum = ({ tick }: { tick: number }) => <p data-testid="sum" data-tick={tick}>{String(usePortfolio().inMarkets)}</p>;
const cache = new Map(), page = (tick: number) => <SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}><Sum tick={tick} /><BufferPanel ctx={h.ctx as never} wallet={wallet} market={market} /></SWRConfig>;
const sum = () => screen.getByTestId("sum").textContent;
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("a stake withdrawn in full, on the portfolio", () => {
  it("leaves the sum at once, and is back in it if the network still shows it later", async () => {
    h.stakes = [stake(1n)]; const v = render(page(0)); const take = await screen.findByTestId("buffer-take"); await waitFor(() => expect(sum()).toBe(String(shares)));
    fireEvent.click(take); await waitFor(() => expect(h.pressed).toEqual(["take"])); await new Promise((r) => setTimeout(r, 40));
    v.rerender(page(1)); expect(sum()).toBe("0"); // the read is still the old one
    vi.useFakeTimers({ toFake: ["Date"] }); vi.setSystemTime(Date.now() + 31_000); v.rerender(page(2)); expect(sum()).toBe(String(shares));
  });
});
