// @vitest-environment happy-dom
/** The creator's one figure, "You made", and what a refused claim of test money says. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";

const h = vi.hoisted(() => ({ events: [] as unknown[], msg: null as string | null }));
const U = 1_000_000n;
vi.mock("@/hooks/lean/useLeanIndexer", () => ({ useIndexerEvents: () => ({ enabled: true, rows: h.events, error: false }) }));
vi.mock("next/navigation", () => ({ useParams: () => ({}), useRouter: () => ({ push: () => {} }), usePathname: () => "/my-markets" }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => null }));
vi.mock("@/components/lean/app/LeanAppProvider", () => ({
  useLeanApp: () => ({ adapter: {}, info: null, error: null, addons: { loaded: true, ctx: null } }),
  useLeanMarkets: () => ({}),
  useLeanAccount: () => ({ wallet: Keypair.generate().publicKey, tokenBalance: 0n, error: null, refresh: async () => {} }),
  useLeanAppFaucet: () => ({ enabled: true, checked: true, busy: false, msg: h.msg, claim: async () => {} }),
}));
import { Result } from "@/components/lean/app/pages/LeanCreatorMarket";
import LeanFaucet from "@/components/lean/app/pages/LeanFaucet";
import { MarketEarnings } from "@/components/lean/addons/CreatorEarnings";
import { callerTag, durableVerdict, memoFor } from "@/app/api/lean/faucet/core";

const lp = Keypair.generate().publicKey.toBase58();
const put = (usd: bigint) => ({ kind: "collateral_deposit", subject: lp, amount: `${usd * U}`, signature: "d", detail: {} });
const text = (id: string) => screen.queryByTestId(id)?.textContent ?? null;
const show = (o: Partial<React.ComponentProps<typeof Result>>) => render(<Result sent={[]} pool={10_000n * U} worth={10_000n * U} lpPortfolio={lp} launcher={null} fees={12n * U} {...o} />);

beforeEach(() => { h.events = [put(9_000n)]; h.msg = null; });
afterEach(cleanup);

describe("You made", () => {
  it("one figure leads, with the fees and the spread under it", () => {
    show({ spread: 2n * U });
    expect(screen.getByTestId("creator-result").textContent).toContain("You made so far");
    expect(text("creator-result-net")).toBe("$1,012.00");
    expect(text("creator-result-fees")).toContain("$12.00"); expect(text("creator-paid-in")).toContain("$2.00");
  });
  it("what is not paid yet is said under it: fees to claim, fees on their way, what open positions owe the vault", () => {
    show({ claimable: 4n * U, waits: 3n * U, pool: 9_990n * U });
    expect(text("creator-result-unpaid")).toBe("Counted in it and not paid yet: $17.00.");
    cleanup(); show({}); expect(text("creator-result-unpaid")).toBeNull();
  });
  it("a loss is called a loss", () => {
    show({ worth: 8_000n * U, pool: 8_000n * U });
    expect(screen.getByTestId("creator-result").textContent).toContain("You lost so far"); expect(text("creator-result-net")).toBe("$988.00");
  });
  it("under the figure: it changes with the price while trades are open, and how much is open", () => {
    const says = (open: bigint | null | undefined) => { cleanup(); show({ open }); return text("creator-result-moves"); };
    expect(says(250n * U)).toBe("Changes with the price while $250.00 of trades are open.");
    expect(says(null)).toBe("Changes with the price while trades are open."); expect(says(undefined)).toBe("Changes with the price while trades are open."); expect(says(9_999n)).toBe("Changes with the price while trades are open.");
    expect(says(0n)).toBeNull();
  });
  it("an ended market's last price stands: nothing is said to change with it", () => {
    for (const open of [250n * U, null, undefined]) { cleanup(); show({ open, ended: true }); expect(text("creator-result-moves")).toBeNull(); }
    cleanup(); show({ open: 250n * U, ended: false }); expect(text("creator-result-moves")).toContain("Changes with the price");
  });
  it("parts of a cent are cut, never rounded up", () => {
    show({ worth: 9_000n * U + 1_005_000n, pool: 9_000n * U + 1_005_000n, fees: 4_999n });
    expect(text("creator-result-net")).toBe("$1.00");
  });
  it("the tile of one market calls its fees fees", () => {
    const e = { market: Keypair.generate().publicKey, claimable: U, claimed: U, intoLiquidity: 0n, liquidityWaits: 0n, liquidityBps: 0n, bufferBps: 1_600n, shareBps: 1_000n } as never;
    const r = render(<MarketEarnings e={e} c={{ busy: null, said: null, claim: async () => {} } as never} />);
    expect(r.container.textContent).toContain("Your fees"); expect(r.container.textContent).not.toContain("Earned");
  });
});

describe("a refused claim", () => {
  const key = Keypair.generate(), NOW = 1_800_000_000_000, H = 3_600_000;
  const tag = callerTag("192.0.2.1", key);
  const grant = (agoMs: number) => ({ err: null, blockTime: Math.floor((NOW - agoMs) / 1000), memo: memoFor(tag, Keypair.generate().publicKey.toBase58(), NOW - agoMs, key) });
  const said = (ago: number[]) => durableVerdict(ago.map(grant), tag, NOW, { perHour: 60, perCallerDay: 2 }, key).error;
  it("says in how many hours the address has room again", () => {
    expect(said([19 * H, 2 * H])).toBe("This network address has already received test funds several times in the last 24 hours. You can claim again in about 5 h, or use the funds you already have.");
    expect(said([23.5 * H, 2 * H])).toContain("You can claim again within an hour,");
    expect(said([23 * H, 19 * H, 2 * H])).toContain("in about 5 h,"); // over the limit: two have to age out
  });
  it("the page links to the public SOL faucet", () => {
    h.msg = "This network address has already received test funds several times in the last 24 hours. You can claim again in about 5 h, or use the funds you already have.";
    render(<LeanFaucet />);
    expect(screen.getByTestId("lean-faucet-elsewhere").querySelector("a")!.getAttribute("href")).toBe("https://faucet.solana.com");
    expect(document.body.textContent).not.toContain("Try again in a little while.");
    cleanup(); h.msg = "the faucet is busy; try again later"; render(<LeanFaucet />);
    expect(text("lean-faucet-elsewhere")).toContain("This faucet's limit is for each hour.");
    cleanup(); h.msg = null; render(<LeanFaucet />); expect(text("lean-faucet-elsewhere")).toBeNull();
  });
});
