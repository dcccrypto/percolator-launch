// @vitest-environment happy-dom
/**
 * AUDIT premainnet-audit M-3. openFlow loops up to 16 fills; each fill's limit used to be re-derived from the LIVE mark (mark +/- 50 bps), so a market drifting
 * during the order dragged the limit with it, and nothing on the page said what size / price / limit the wallet would be asked to sign.
 * Expected: the first fill's limit bounds the whole order; the ticket shows size, price and limit before the click.
 */
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import { Keypair, PublicKey, TransactionInstruction } from "@solana/web3.js";
import type { EngineAccount, EngineAdapter, EnginePlan } from "@/lib/engine/types";
import { DEFAULT_MAX_SLIPPAGE_BPS } from "@percolator/lean";
import { DEFAULT_OPEN_SLIPPAGE_BPS, openFlow, openLimitPrice, sizeForNotional } from "@/lib/engine/flows";
import { LeanAdapter, tradeLimitOf } from "@/lib/engine/lean";
import { OpenPreview } from "@/components/lean/OpenPreview";
import { FixtureConnection } from "./helpers/fixture-connection";
import { rewriteDeployment, rewriteFixture } from "./helpers/rewrite-chain";

afterEach(cleanup);
const OWNER = Keypair.generate().publicKey, ADDR = Keypair.generate().publicKey;
const ix = () => new TransactionInstruction({ programId: PublicKey.default, keys: [], data: Buffer.from("x") });

describe("openFlow: one limit for the whole order", () => {
  it("every later fill carries the limit of the first one, even when the live mark has moved", async () => {
    let size = 0n, mark = 100_000_000n; // quote atoms per base unit
    const acct = (): EngineAccount => ({ address: ADDR, owner: OWNER, capital: 1n, lockedMargin: 0n, equity: 1n, totalMaintenanceMargin: 0n, totalInitialMargin: 0n,
      positions: size === 0n ? [] : [{ marketId: "M", symbol: "M", side: "long", size, rawSize: size, notional: 0n, unsettledPnl: 0n, bookedPnl: 0n, pnl: 0n, maintenanceMargin: 0n }] });
    const seen: Array<bigint | undefined> = [];
    const f = {
      kind: "lean", capabilities: {}, findAccount: async () => acct(), getAccount: async () => acct(), isTransientError: () => false,
      planOpen: async (a: { size: bigint; limitPrice?: bigint }): Promise<EnginePlan> => {
        seen.push(a.limitPrice);
        const limit = a.limitPrice ?? openLimitPrice(mark, "long");
        mark += mark / 100n; // the market runs up 1% between fills
        return { label: "open", instructions: [ix()], signers: [], limitPrice: limit };
      },
    };
    const sender = async () => { size += 400_000n; return "sig"; }; // the matcher fills 0.4 per step
    await openFlow({ adapter: f as unknown as EngineAdapter, connection: {} as never, wallet: { publicKey: OWNER }, sender: sender as never, sleep: async () => {} }, { marketId: "M", side: "long", size: 1_000_000n });
    expect(seen).toHaveLength(3);
    expect(seen[0]).toBeUndefined();
    expect(seen[1]).toBe(openLimitPrice(100_000_000n, "long"));
    expect(seen[2]).toBe(seen[1]);
  });
});

describe("openFlow: a refusal after some fills says how much is open", () => {
  it("fill 2 refused past the pinned limit (execPriceClamp 130): the error names the part that is open and keeps the cause", async () => {
    let size = 0n, n = 0;
    const acct = (): EngineAccount => ({ address: ADDR, owner: OWNER, capital: 1n, lockedMargin: 0n, equity: 1n, totalMaintenanceMargin: 0n, totalInitialMargin: 0n,
      positions: size === 0n ? [] : [{ marketId: "M", symbol: "M", side: "long", size, rawSize: size, notional: 0n, unsettledPnl: 0n, bookedPnl: 0n, pnl: 0n, maintenanceMargin: 0n }] });
    const f = { kind: "lean", capabilities: {}, explainError: () => "price outside the limit", findAccount: async () => acct(), getAccount: async () => acct(), isTransientError: () => false,
      planOpen: async (): Promise<EnginePlan> => ({ label: "open", instructions: [ix()], signers: [], limitPrice: 1n }) };
    const refusal = Object.assign(new Error("custom program error: 0x82"), {});
    const sender = async () => { if (++n === 2) throw refusal; size += 400_000n; return "sig"; };
    const err = await openFlow({ adapter: f as unknown as EngineAdapter, connection: {} as never, wallet: { publicKey: OWNER }, sender: sender as never, sleep: async () => {} }, { marketId: "M", side: "long", size: 1_000_000n }).catch((e) => e);
    expect(String(err.message)).toMatch(/stopped after 1 fill\(s\): 0\.4 of 1 is open, the rest was not opened/);
    expect(err.name).toBe("EngineRefusal");
    expect(err.code).toBe(130);
    expect(err.cause.cause).toBe(refusal);
    // a refusal on the FIRST fill is reported as it is (nothing opened)
    n = 0; size = 0n;
    const first = await openFlow({ adapter: f as unknown as EngineAdapter, connection: {} as never, wallet: { publicKey: OWNER }, sender: (async () => { throw refusal; }) as never, sleep: async () => {} }, { marketId: "M", side: "long", size: 1_000_000n }).catch((e) => e);
    expect(first.name).toBe("EngineRefusal");
    expect(first.message).not.toMatch(/stopped after/);
  });
  it("fill 2 without a clear answer: the text does not say that the rest was not opened", async () => {
    let size = 0n, n = 0;
    const acct = (): EngineAccount => ({ address: ADDR, owner: OWNER, capital: 1n, lockedMargin: 0n, equity: 1n, totalMaintenanceMargin: 0n, totalInitialMargin: 0n,
      positions: size === 0n ? [] : [{ marketId: "M", symbol: "M", side: "long", size, rawSize: size, notional: 0n, unsettledPnl: 0n, bookedPnl: 0n, pnl: 0n, maintenanceMargin: 0n }] });
    const f = { kind: "lean", capabilities: {}, explainError: () => "price outside the limit", findAccount: async () => acct(), getAccount: async () => acct(), isTransientError: () => false,
      planOpen: async (): Promise<EnginePlan> => ({ label: "open", instructions: [ix()], signers: [], limitPrice: 1n }) };
    const refusal = new Error("Confirmation timeout (90s) — tx may still land. Check explorer: abc");
    const sender = async () => { if (++n === 2) throw refusal; size += 400_000n; return "sig"; };
    const err = await openFlow({ adapter: f as unknown as EngineAdapter, connection: {} as never, wallet: { publicKey: OWNER }, sender: sender as never, sleep: async () => {} }, { marketId: "M", side: "long", size: 1_000_000n }).catch((e) => e);
    expect(String(err.message)).toMatch(/0\.4 of 1 is open, the rest may still open: look at your position before you order again/); expect(String(err.message)).not.toMatch(/was not opened/);
  });
});

describe("LeanAdapter.planOpen reports and honours the limit", () => {
  const deployment = rewriteDeployment();
  const adapter = new LeanAdapter(new FixtureConnection(rewriteFixture()).asConnection(), deployment);
  it("plan.limitPrice is the price inside the TradeWithMatcher instruction; an explicit limitPrice is used as given", async () => {
    const rows = await adapter.client.findPortfolios();
    const holder = rows.find((r) => r.data.legs.some((l) => l.sideName === "long" && l.rawBasis > 0n))!;
    const mark = (await adapter.getMarkets()).find((m) => m.symbol === "BTC")!.markPrice;
    const auto = await adapter.planOpen({ owner: holder.data.owner, account: holder.address, marketId: "BTC", side: "long", size: 1_000n });
    expect(auto.instructions.at(-1)!.data.readBigUInt64LE(11)).toBe(auto.limitPrice); // market 1 is the first row: [op][onlyReduce, buy, qty u64, limit u64]
    expect(tradeLimitOf(auto.instructions)).toBe(auto.limitPrice);
    const pinned = await adapter.planOpen({ owner: holder.data.owner, account: holder.address, marketId: "BTC", side: "long", size: 1_000n, limitPrice: mark + 7n });
    expect(pinned.limitPrice).toBe(mark + 7n);
    // the figure the ticket shows before the click (OpenPreview uses openLimitPrice) is the one the wallet is asked to sign
    expect(auto.limitPrice).toBe(openLimitPrice(mark, "long"));
  });
});

describe("OpenPreview", () => {
  it("the ticket's allowance is the SDK's own, which the wallet signs", () => expect(DEFAULT_OPEN_SLIPPAGE_BPS).toBe(DEFAULT_MAX_SLIPPAGE_BPS));
  it("shows the size, the price and the worst price the order accepts, from the same formulas as the flow", () => {
    render(<OpenPreview symbol="BTC" side="long" notional={1_000_000_000n} mark={100_000_000_000n} />); // $1,000 at $100,000
    expect(screen.getByTestId("lean-preview-size").textContent).toContain("0.01 BTC");
    expect(screen.getByTestId("lean-preview-limit").textContent).toBe("$101000");
    expect(sizeForNotional(1_000_000_000n, 100_000_000_000n)).toBe(10_000n);
    cleanup();
    render(<OpenPreview symbol="BTC" side="short" notional={1_000_000_000n} mark={100_000_000_000n} />);
    expect(screen.getByTestId("lean-preview-limit").textContent).toBe("$99000");
    expect(screen.getByTestId("lean-open-preview").textContent).toMatch(/sell about/);
  });
  it("a cheap asset shows enough digits for the limit to differ from the price", () => {
    render(<OpenPreview symbol="MEME" side="long" notional={1_000_000n} mark={12_300n} />); // $0.0123
    expect(screen.getByTestId("lean-preview-limit").textContent).not.toBe("$0.01");
    expect(screen.getByTestId("lean-preview-limit").textContent).toMatch(/^\$0\.0124\d*$/);
  });
  it("an amount too small for one unit of size says so instead of promising a position", () => {
    render(<OpenPreview symbol="BTC" side="long" notional={1n} mark={100_000_000_000n} />);
    expect(screen.getByTestId("lean-open-preview").textContent).toMatch(/too small/);
  });
});
