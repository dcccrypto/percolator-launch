/**
 * #3611 on /stake: a first-loss pool the API could not value (`tvl: null`) shows a dash for its TVL and for the
 * page's Total Staked, and a stake in it whose own units read also failed is shown as unknown (a dash), never valued
 * from a vault-only figure. With a TVL the API could read (vault + deployed) the stake is still valued from it.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Keypair, PublicKey } from "@solana/web3.js";
import { ACCOUNT_SIZE } from "@solana/spl-token";
import { ACCOUNT_KIND, INSURANCE_UNITS_FIELD_OFF_V22, LAYOUT_V22, STAKE_POOL_FIELD_OFF_V5, STAKE_POOL_SIZE_V5, WRAPPER_ACCOUNT_MAGIC } from "@/lib/v22/sdk";
import { __setDevnetV22ForTest } from "@/lib/v22/flag";

const STAKE_PROGRAM = new PublicKey("Stake11111111111111111111111111111111111111");
const WALLET = new PublicKey("9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin");
const MINT = new PublicKey("So11111111111111111111111111111111111111112");
const SLAB = new PublicKey("4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T");
const LP_MINT = new PublicKey("Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB");
const POOL_PDA = new PublicKey("SysvarC1ock11111111111111111111111111111111");
const LP_ATA = new PublicKey("SysvarRecentB1ockHashes11111111111111111111");
const VAULT = Keypair.generate().publicKey;
const UNITS = Keypair.generate().publicKey;

const h = vi.hoisted(() => ({
  getAccountInfo: vi.fn(),
  fetch: vi.fn(),
  conn: null as unknown as { connection: Record<string, unknown> },
  wallet: null as unknown as Record<string, unknown>,
  unitsReadable: false,
  liquidAtoms: 0n,
  failLpReads: 0,
}));
h.conn = { connection: { getAccountInfo: (...a: unknown[]) => h.getAccountInfo(...a), getSlot: async () => 0, getTokenAccountBalance: async () => { throw new Error("n/a"); } } };
h.wallet = { connected: true, publicKey: WALLET, signTransaction: () => undefined };

vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => h.wallet, useConnectionCompat: () => h.conn }));
vi.mock("@percolatorct/sdk", async (orig) => ({
  ...(await orig<typeof import("@percolatorct/sdk")>()),
  deriveStakePool: () => [POOL_PDA, 255],
  deriveDepositPda: () => [PublicKey.default, 255],
  deriveStakeVaultAuth: () => [PublicKey.default, 255],
}));
vi.mock("@/lib/v22/sdk", async (orig) => ({
  ...(await orig<typeof import("@/lib/v22/sdk")>()),
  // The page's own InsuranceUnits read fails (as on a rate-limited devnet RPC).
  deriveInsuranceUnitsV22: () => {
    if (!h.unitsReadable) throw new Error("429 Too Many Requests");
    return [UNITS, 255];
  },
}));
vi.mock("@solana/spl-token", async (orig) => ({
  ...(await orig<typeof import("@solana/spl-token")>()),
  getAssociatedTokenAddressSync: (mint: PublicKey) => (mint.equals(LP_MINT) ? LP_ATA : PublicKey.default),
  unpackAccount: (address: PublicKey, info: { data: Buffer }) => {
    if (!info || info.data.length !== 165) throw new Error("TokenInvalidAccountSizeError");
    return { address, amount: Buffer.from(info.data).readBigUInt64LE(64) };
  },
}));
vi.mock("@/lib/config", () => ({ getConfig: () => ({ vaultProgramId: STAKE_PROGRAM.toBase58() }) }));
vi.mock("@/hooks/useStakeDepositByPool", () => ({ useStakeDepositByPool: () => ({ deposit: vi.fn(), loading: false, error: null }) }));
vi.mock("@/hooks/useStakeWithdrawByPool", () => ({ useStakeWithdrawByPool: () => ({ withdraw: vi.fn(), loading: false, error: null }) }));
vi.mock("@/components/market/MarketLogo", () => ({ MarketLogo: () => null }));
vi.mock("@/components/wallet/ConnectWalletCta", () => ({ ConnectWalletCta: ({ label }: { label: string }) => <button>{label}</button> }));

import StakePage from "@/app/stake/RustPage";

function apiPool(tvl: number | null) {
  return {
    poolAddress: "pool-AAA", slabAddress: SLAB.toBase58(), collateralMint: MINT.toBase58(), lpMint: LP_MINT.toBase58(), vault: LP_MINT.toBase58(),
    name: "AAA", symbol: "AAA", logoUrl: null, tvl, tvlRaw: "500000000", poolValue: tvl, apr: null,
    capTotal: 0, capTotalRaw: "0", capUsed: 500, capUsedRaw: "500000000", cooldownSlots: 0, totalLpSupply: 1_000_000_000, vaultBalance: 500,
    poolMode: 0, adminTransferred: false, stakeKind: "first-loss", deployedValue: tvl === null ? null : 400, liquidValue: tvl === null ? null : 500, unclaimedValue: 0,
  };
}
function v5PoolData(): Buffer {
  const d = new Uint8Array(STAKE_POOL_SIZE_V5);
  const v = new DataView(d.buffer);
  const F = STAKE_POOL_FIELD_OFF_V5;
  d.set([0x53, 0x50, 0x4f, 0x4f, 0x4c, 0x5f, 0x56, 0x31], F.reserved);
  d[F.version] = 5; d[F.riskMode] = 1; d[F.consentVersion] = 2;
  v.setUint16(F.deployTargetBps, 5000, true); v.setUint16(F.liquidBufferBps, 3000, true); v.setUint16(F.hysteresisBps, 500, true);
  v.setBigUint64(176, 1_000_000_000n, true); // total LP supply
  if (h.unitsReadable) {
    v.setBigUint64(168, 1_000_000_000n, true); // deposited
    v.setBigUint64(200, 1_000_000_000n - h.liquidAtoms, true); // flushed; liquid is returned later
  }
  for (const off of [F.slab, 40, 72, F.vault, F.percolatorProgram]) d.set(Keypair.generate().publicKey.toBytes(), off);
  if (h.unitsReadable) d.set(VAULT.toBytes(), F.vault);
  d.set(LP_MINT.toBytes(), 104);
  return Buffer.from(d);
}
function unitsData(): Buffer {
  const d = Buffer.alloc(16 + 192);
  const b = 16, F = INSURANCE_UNITS_FIELD_OFF_V22;
  d.writeBigUInt64LE(WRAPPER_ACCOUNT_MAGIC, 0);
  d.writeUInt16LE(LAYOUT_V22.version, 8);
  d[10] = ACCOUNT_KIND.InsuranceUnits;
  d.set(SLAB.toBytes(), b + F.marketGroup);
  d.writeBigUInt64LE(1_000_000_000n, b + F.unitsTotal);
  d.writeBigUInt64LE(500_000_000n, b + F.unitsStake);
  d.writeBigUInt64LE(500_000_000n, b + F.unitsCreator);
  d.writeBigUInt64LE(1_000_000_000n, b + F.snapInsuranceMintAtoms);
  d.writeBigUInt64LE(1_000_000_000n, b + F.snapInsuranceFreeAtoms);
  d[b + F.version] = 1;
  return d;
}
function lpTokenAccountData(amount: bigint): Buffer {
  const d = Buffer.alloc(ACCOUNT_SIZE);
  LP_MINT.toBuffer().copy(d, 0);
  WALLET.toBuffer().copy(d, 32);
  d.writeBigUInt64LE(amount, 64);
  d[108] = 1;
  return d;
}

beforeEach(() => {
  __setDevnetV22ForTest(true);
  h.unitsReadable = false;
  h.liquidAtoms = 0n;
  h.failLpReads = 0;
  h.getAccountInfo.mockReset();
  h.fetch.mockReset();
  vi.stubGlobal("fetch", h.fetch);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  h.getAccountInfo.mockImplementation(async (pk: PublicKey) => {
    if (pk.equals(POOL_PDA)) return { data: v5PoolData(), owner: STAKE_PROGRAM, lamports: 1, executable: false };
    // The wallet holds half the pool's LP; the pool vault holds $500 (the vault-only figure).
    if (pk.equals(LP_ATA)) {
      if (h.failLpReads > 0) { h.failLpReads--; throw new Error("temporary RPC failure"); }
      return { data: lpTokenAccountData(h.unitsReadable ? 900_000_000n : 500_000_000n), owner: STAKE_PROGRAM, lamports: 1, executable: false };
    }
    if (h.unitsReadable && pk.equals(VAULT)) return { data: lpTokenAccountData(h.liquidAtoms), owner: STAKE_PROGRAM, lamports: 1, executable: false };
    if (h.unitsReadable && pk.equals(UNITS)) return { data: unitsData(), owner: STAKE_PROGRAM, lamports: 1, executable: false };
    return null;
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  __setDevnetV22ForTest(null);
});

const lpReads = () => h.getAccountInfo.mock.calls.filter(([pk]: [PublicKey]) => pk.equals(LP_ATA)).length;

describe("first-loss position refresh after keeper recovery", () => {
  it("re-reads the position after a later on-chain sync without a page reload", async () => {
    h.unitsReadable = true;
    h.fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ pools: [apiPool(900)] }) });
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    render(<StakePage />);
    await waitFor(() => expect(stat("Your Deposits")).toBe("$450.00"), { timeout: 5000 });
    const withdraw = screen.getByTestId("stake-withdraw-available") as HTMLButtonElement;
    expect(withdraw.disabled).toBe(true); // vault empty after the confirmed withdrawal
    fireEvent.click(screen.getByTestId("stake-tab-withdraw"));
    await waitFor(() => expect(screen.getAllByTestId("stake-withdraw-cap-note")).toHaveLength(2), { timeout: 5000 });
    expect(screen.getAllByTestId("stake-withdraw-cap-note").every((note) => note.textContent?.includes("$0.00"))).toBe(true);
    expect(document.visibilityState).toBe("visible");
    const before = lpReads();

    h.liquidAtoms = 500_000_000n; // keeper sync returned collateral after the 2-second follow-up
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });

    expect(lpReads()).toBeGreaterThan(before);
    expect(withdraw.disabled).toBe(false);
    expect(screen.getAllByTestId("stake-withdraw-cap-note").every((note) => note.textContent?.includes("$500.00"))).toBe(true);
  });

  it("refreshes the Withdraw tab silently: no Checking flash while the poll re-reads", async () => {
    h.unitsReadable = true;
    h.fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ pools: [apiPool(900)] }) });
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    render(<StakePage />);
    await waitFor(() => expect(stat("Your Deposits")).toBe("$450.00"), { timeout: 5000 });
    fireEvent.click(screen.getByTestId("stake-tab-withdraw"));
    await waitFor(() => expect(screen.getAllByTestId("stake-withdraw-cap-note")).toHaveLength(2), { timeout: 5000 });
    expect(screen.queryByText("Checking staked balance…")).toBeNull();

    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => { release = r; });
    const inner = h.getAccountInfo.getMockImplementation()!;
    h.getAccountInfo.mockImplementation(async (pk: PublicKey) => { if (pk.equals(LP_ATA)) await gate; return inner(pk); });
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    // The re-read is in flight (blocked on the gate): the tab keeps its last read and shows no loading line.
    expect(screen.queryByText("Checking staked balance…")).toBeNull();
    expect(screen.getAllByTestId("stake-withdraw-cap-note")).toHaveLength(2);
    await act(async () => { release(); });
  });

  it("does not poll a fee-only position for insurance recovery", async () => {
    h.fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ pools: [{ ...apiPool(900), stakeKind: "fee-only" }] }) });
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    render(<StakePage />);
    await waitFor(() => expect(stat("Your Deposits")).toBe("$450.00"), { timeout: 5000 });
    const before = lpReads();

    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });

    expect(lpReads()).toBe(before);
  });

  it("retries after a temporary position-read failure instead of stopping the recovery watch", async () => {
    h.unitsReadable = true;
    h.fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ pools: [apiPool(900)] }) });
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    render(<StakePage />);
    await waitFor(() => expect((screen.getByTestId("stake-withdraw-available") as HTMLButtonElement).disabled).toBe(true), { timeout: 5000 });

    h.failLpReads = 2; // parent card and selected-pool widget both fail once
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(screen.queryByTestId("stake-withdraw-available")).toBeNull();
    const afterFailure = lpReads();

    h.liquidAtoms = 500_000_000n;
    await act(async () => { await vi.advanceTimersByTimeAsync(30_000); });
    expect(lpReads()).toBeGreaterThan(afterFailure);
    expect((screen.getByTestId("stake-withdraw-available") as HTMLButtonElement).disabled).toBe(false);
  });
});

const stat = (label: string) => screen.getByText(label).nextElementSibling?.textContent;
const row = () => screen.getByTitle("Open AAA chart").closest("div[class*='cursor-pointer']") as HTMLElement;

describe("#3611 /stake with a first-loss pool the API could not value", () => {
  it("TVL, Total Staked, the stake and Your Deposits are dashes, never a vault-only dollar figure", async () => {
    h.fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ pools: [apiPool(null)] }) });
    render(<StakePage />);
    await waitFor(() => expect(screen.getByTitle("Open AAA chart")).toBeTruthy());
    await waitFor(() => expect(stat("Total Staked")).toBe("—"));
    const cells = within(row()).getAllByText((_, el) => el?.tagName === "SPAN" && /^(—|\$)/.test(el.textContent ?? "") && el.children.length === 0);
    expect(cells.map((c) => c.textContent)).toContain("—"); // the TVL cell
    expect(cells.map((c) => c.textContent)).not.toContain("$500.00");
    expect(cells.map((c) => c.textContent)).not.toContain("$250.00");
    await waitFor(() => expect(stat("Your Deposits")).toBe("—"));
    expect(document.body.textContent).not.toContain("$250.00");
    expect(document.body.textContent).not.toContain("$500.00 ");
  });

  it("with a TVL the API could read (vault + deployed = $900), the stake is half of it", async () => {
    h.fetch.mockResolvedValue({ ok: true, status: 200, json: async () => ({ pools: [apiPool(900)] }) });
    render(<StakePage />);
    await waitFor(() => expect(stat("Total Staked")).toBe("$900.00"));
    await waitFor(() => expect(stat("Your Deposits")).toBe("$450.00"));
  });
});
