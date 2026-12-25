/** Money in a market that is on no list any more: found, named, and taken out with one press. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { SWRConfig } from "swr";
import { Keypair } from "@solana/web3.js";

const h = vi.hoisted(() => ({ seats: [] as unknown[], accounts: new Map<string, unknown>(), sent: [] as unknown[] }));
vi.mock("@percolator/lean", async (orig) => { const o = await orig<{ companions: { poolOrders: object } }>(); return { ...o, companions: { ...o.companions, poolOrders: { ...o.companions.poolOrders, findSeats: async () => h.seats } } }; });
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({}) }));
vi.mock("@/lib/engine/addons/seat/plans", () => ({ planLeave: async (a: { pool: unknown }) => { h.sent.push(a.pool); return { label: "withdraw", instructions: [], signers: [] }; } }));
vi.mock("@/lib/engine/addons/context", async (orig) => ({ ...(await orig<object>()), runPlan: async (_d: unknown, _l: string, plan: () => Promise<unknown>) => ({ plan: await plan(), signature: "S" }) }));
import { ClosedSeats } from "@/components/lean/addons/ClosedSeats";

const key = () => Keypair.generate().publicKey, wallet = key(), U = 1_000_000n;
const ctx = { conn: {}, dep: { risk: { program: key() } }, lean: { getAccount: async (p: { toBase58(): string }) => { const a = h.accounts.get(p.toBase58()); if (a instanceof Error) throw a; return a; } } } as never;
const add = (worth: bigint | Error, positions = 0) => { const s = { address: key(), rcfg: key(), portfolio: key(), pool: { market: key() } }; h.seats.push(s); h.accounts.set(s.portfolio.toBase58(), worth instanceof Error ? worth : { owner: s.address, equity: worth * U, positions: Array(positions).fill({}) }); return s; };
const show = (items: unknown[] | null) => render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><ClosedSeats ctx={ctx} wallet={wallet} items={items as never} /></SWRConfig>);
beforeEach(() => { h.seats = []; h.accounts.clear(); h.sent = []; }); afterEach(cleanup);

it("shows only what no market on the page holds, and takes it out", async () => {
  const listed = add(5n), gone = add(42n); show([{ riskCfg: listed.rcfg }, { riskCfg: null }]);
  await waitFor(() => expect(screen.getAllByTestId("closed-seat")).toHaveLength(1));
  expect(screen.getByTestId("closed-seat-worth").textContent).toBe("$42.00"); fireEvent.click(screen.getByTestId("closed-seat-take"));
  await waitFor(() => expect(screen.getByTestId("closed-seats-said").textContent).toMatch(/Withdrawn/)); expect(h.sent).toEqual([gone.pool]);
});
it("nothing before the markets are read, nothing when all is listed", async () => {
  const s = add(5n), a = show(null); await new Promise((r) => setTimeout(r, 30)); expect(a.container.textContent).toBe(""); cleanup();
  const b = show([{ riskCfg: s.rcfg }]); await new Promise((r) => setTimeout(r, 30)); expect(b.container.textContent).toBe("");
});
it("one that cannot be read is said, and does not hide the others", async () => {
  add(new Error("x")); add(7n, 1); show([]); await waitFor(() => expect(screen.getByTestId("closed-seats-unread").textContent).toMatch(/^One account/)); expect(screen.getByTestId("closed-seat-take").textContent).toBe("Withdraw free");
});
