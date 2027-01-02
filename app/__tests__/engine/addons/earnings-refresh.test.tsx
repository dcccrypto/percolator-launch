// @vitest-environment happy-dom
/** The creator's fees on screen follow every answer of the chain, for each place that shows them. SWR takes any two Maps for equal: the first answer stayed until a reload. */
import { expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
const h = vi.hoisted(() => ({ v: 5n }));
vi.mock("@/lib/engine/addons/launcher/earnings", async (o) => ({ ...(await o<object>()), readEarnings: async (_c: unknown, r: PublicKey[]) => new Map(r.map((k) => [k.toBase58(), { claimable: h.v }])) }));
import { useEarnings } from "@/components/lean/addons/CreatorEarnings";
const k = Keypair.generate().publicKey, ctx = {} as never; let mut: () => Promise<unknown>;
const Child = () => { const e = useEarnings(ctx, [k]); mut = () => e.mutate(); return <p data-testid="c">{[...(e.data?.values() ?? [])].map((x) => String(x.claimable)).join()}</p>; };
const Page = () => { const e = useEarnings(ctx, [k]); return <div><p data-testid="p">{e.data ? [...e.data.values()].map((x) => String(x.claimable)).join() : "-"}</p><Child /></div>; };
it("INVARIANT: a later answer replaces the first one, in every place that shows it", async () => { render(<Page />); await waitFor(() => expect(screen.getByTestId("c").textContent).toBe("5")); h.v = 0n; await act(async () => { await mut(); }); expect(screen.getByTestId("c").textContent).toBe("0"); expect(screen.getByTestId("p").textContent).toBe("0"); });
