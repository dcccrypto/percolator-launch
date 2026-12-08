/**
 * v22dev item 14: beta gate read model + UI (out/dev-gate-abi.md §2, DRAFT). Buffers are built byte-for-byte from the
 * ABI tables, so a decoder offset that drifts from the doc fails here.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { Keypair } from "@solana/web3.js";
import { WRAPPER_MAGIC } from "@/lib/limits/constants";
import {
  betaRoom,
  decodeBetaAllow,
  decodeBetaGate,
  isBetaGateBlockedPath,
  isBetaGateEnabled,
  BETA_GATE_LEN,
  BETA_ALLOW_LEN,
} from "@/lib/v22/beta-gate";
import { BETA_GATE_COPY } from "@/lib/v22/copy";
import { WRAPPER_ERR_V22 } from "@/lib/v22/wrapper-errors";
import { V22_ERROR_CODE_MAP } from "@/lib/v22/error-copy";

const ADMIN = Keypair.generate().publicKey;
const AUTH = Keypair.generate().publicKey;
const GUARD = Keypair.generate().publicKey;
const WALLET = Keypair.generate().publicKey;

function hdr(buf: Uint8Array, kind: number, magic = WRAPPER_MAGIC) {
  const dv = new DataView(buf.buffer);
  dv.setBigUint64(0, magic, true);
  dv.setUint16(8, 19, true);
  buf[10] = kind;
}
function putU128(buf: Uint8Array, off: number, v: bigint) {
  const dv = new DataView(buf.buffer);
  dv.setBigUint64(off, v & ((1n << 64n) - 1n), true);
  dv.setBigUint64(off + 8, v >> 64n, true);
}
function gateBuf(o: { flags?: number; globalCap?: bigint; globalDep?: bigint; walletCap?: bigint; maxAge?: bigint; kind?: number; len?: number; magic?: bigint } = {}) {
  const buf = new Uint8Array(o.len ?? BETA_GATE_LEN);
  hdr(buf, o.kind ?? 20, o.magic);
  const b = 16;
  buf[b] = 1;
  buf[b + 1] = o.flags ?? 0;
  buf[b + 2] = 254;
  buf.set(ADMIN.toBytes(), b + 8);
  buf.set(AUTH.toBytes(), b + 40);
  buf.set(GUARD.toBytes(), b + 72);
  putU128(buf, b + 104, o.globalCap ?? 25_000_000_000n);
  putU128(buf, b + 120, o.globalDep ?? 0n);
  putU128(buf, b + 136, o.walletCap ?? 1_000_000_000n);
  new DataView(buf.buffer).setBigUint64(b + 152, o.maxAge ?? 0n, true);
  return buf;
}
function entryBuf(o: { allowed?: number; cap?: bigint; dep?: bigint; kind?: number } = {}) {
  const buf = new Uint8Array(BETA_ALLOW_LEN);
  hdr(buf, o.kind ?? 21);
  const b = 16;
  buf[b] = 1;
  buf[b + 1] = o.allowed ?? 1;
  buf.set(WALLET.toBytes(), b + 8);
  putU128(buf, b + 40, o.cap ?? 0n);
  putU128(buf, b + 56, o.dep ?? 0n);
  return buf;
}

describe("decoders (ABI §2)", () => {
  it("gate: every field at its ABI offset; flags bit0 = reduce-only", () => {
    const g = decodeBetaGate(gateBuf({ flags: 1, globalCap: 25_000_000_000n, globalDep: 7n, walletCap: 1_000_000_000n, maxAge: 120n }))!;
    expect(g.reduceOnly).toBe(true);
    expect(g.admin.equals(ADMIN) && g.allowlistAuthority.equals(AUTH) && g.guardian.equals(GUARD)).toBe(true);
    expect(g.globalDepositCapAtoms).toBe(25_000_000_000n);
    expect(g.globalDepositedAtoms).toBe(7n);
    expect(g.defaultWalletCapAtoms).toBe(1_000_000_000n);
    expect(g.maxOpenOracleAgeSlots).toBe(120n);
    expect(decodeBetaGate(gateBuf({ flags: 0 }))!.reduceOnly).toBe(false);
  });
  it("u128 above 2^64 decodes", () => {
    expect(decodeBetaGate(gateBuf({ globalCap: (1n << 70n) + 5n }))!.globalDepositCapAtoms).toBe((1n << 70n) + 5n);
  });
  it("entry: allowed, wallet, cap, deposited", () => {
    const e = decodeBetaAllow(entryBuf({ allowed: 1, cap: 500n, dep: 200n }))!;
    expect(e.allowed).toBe(true);
    expect(e.wallet.equals(WALLET)).toBe(true);
    expect(e.capAtoms).toBe(500n);
    expect(e.depositedAtoms).toBe(200n);
  });
  it("NEGATIVE CONTROL: wrong length, magic or kind -> null (never guessed)", () => {
    expect(decodeBetaGate(gateBuf({ len: 207 }))).toBeNull();
    expect(decodeBetaGate(gateBuf({ kind: 21 }))).toBeNull();
    expect(decodeBetaGate(gateBuf({ magic: 1n }))).toBeNull();
    expect(decodeBetaAllow(entryBuf({ kind: 20 }))).toBeNull();
    expect(decodeBetaAllow(gateBuf())).toBeNull();
  });
});

describe("room (ABI §2.2)", () => {
  const gate = decodeBetaGate(gateBuf({ globalCap: 10_000n, globalDep: 9_000n, walletCap: 3_000n }))!;
  it("not listed (no entry, or allowed = 0): no room", () => {
    expect(betaRoom(gate, null)).toEqual({ listed: false, walletRoomAtoms: 0n, globalRoomAtoms: 1_000n });
    expect(betaRoom(gate, decodeBetaAllow(entryBuf({ allowed: 0 })))!.listed).toBe(false);
  });
  it("cap 0 uses the gate default; the global room bounds the wallet room", () => {
    expect(betaRoom(gate, decodeBetaAllow(entryBuf({ cap: 0n, dep: 2_500n })))!.walletRoomAtoms).toBe(500n);
    expect(betaRoom(gate, decodeBetaAllow(entryBuf({ cap: 0n, dep: 0n })))!.walletRoomAtoms).toBe(1_000n); // global binds
    expect(betaRoom(gate, decodeBetaAllow(entryBuf({ cap: 800n, dep: 100n })))!.walletRoomAtoms).toBe(700n);
  });
  it("over-cap (cap lowered below deposited) saturates at 0, never negative", () => {
    expect(betaRoom(gate, decodeBetaAllow(entryBuf({ cap: 100n, dep: 500n })))!.walletRoomAtoms).toBe(0n);
  });
});

describe("flag, routes", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("flag off by default; create routes hidden only when on", () => {
    expect(isBetaGateEnabled()).toBe(false);
    vi.stubEnv("NEXT_PUBLIC_BETA_GATE", "1");
    expect(isBetaGateEnabled()).toBe(true);
    expect(isBetaGateBlockedPath("/create", true)).toBe(true);
    expect(isBetaGateBlockedPath("/create/step-2", true)).toBe(true);
    expect(isBetaGateBlockedPath("/my-markets", true)).toBe(true);
    expect(isBetaGateBlockedPath("/creator", true)).toBe(false);
    expect(isBetaGateBlockedPath("/create", false)).toBe(false);
  });
});

describe("copy (ABI §1): every refusal that touches trading says exits still work", () => {
  it.each([WRAPPER_ERR_V22.OracleStaleOpen, WRAPPER_ERR_V22.BetaReduceOnly])("code %i", (code) => {
    expect(V22_ERROR_CODE_MAP[code]).toMatch(/close/);
    expect(V22_ERROR_CODE_MAP[code]).toMatch(/withdraw/);
  });
  it("codes match the ABI allocation 140..146", () => {
    expect([WRAPPER_ERR_V22.OracleStaleOpen, WRAPPER_ERR_V22.BetaNotAllowlisted, WRAPPER_ERR_V22.BetaWalletDepositCap, WRAPPER_ERR_V22.BetaGlobalDepositCap, WRAPPER_ERR_V22.BetaReduceOnly, WRAPPER_ERR_V22.BetaGateInvalid, WRAPPER_ERR_V22.BetaAdminOnly]).toEqual([140, 141, 142, 143, 144, 145, 146]);
  });
});

// ── UI ───────────────────────────────────────────────────────────────────────
const view = vi.hoisted(() => ({ v: { enabled: false, gate: null as unknown, entry: null, room: null as unknown, loaded: true } }));
vi.mock("@/hooks/useBetaGate", () => ({ useBetaGate: () => view.v }));
import { BetaGateBanner } from "@/components/beta/BetaGateBanner";
import { BetaGateStatus } from "@/components/beta/BetaGateStatus";

describe("BetaGateBanner / BetaGateStatus", () => {
  it("NEGATIVE CONTROL: flag off renders nothing", () => {
    view.v = { enabled: false, gate: decodeBetaGate(gateBuf({ flags: 1 })), entry: null, room: null, loaded: true };
    const { container } = render(<><BetaGateBanner /><BetaGateStatus /></>);
    expect(container.innerHTML).toBe("");
  });
  it("reduce-only on: banner says exits still work", () => {
    view.v = { enabled: true, gate: decodeBetaGate(gateBuf({ flags: 1 })), entry: null, room: null, loaded: true };
    render(<BetaGateBanner />);
    expect(screen.getByTestId("beta-reduce-only-banner").textContent).toBe(BETA_GATE_COPY.reduceOnlyBanner);
  });
  it("reduce-only off: no banner", () => {
    view.v = { enabled: true, gate: decodeBetaGate(gateBuf({ flags: 0 })), entry: null, room: null, loaded: true };
    const { container } = render(<BetaGateBanner />);
    expect(container.innerHTML).toBe("");
  });
  it("status: listed with room, or not listed", () => {
    const gate = decodeBetaGate(gateBuf({ globalCap: 25_000_000_000n, globalDep: 5_000_000_000n, walletCap: 1_000_000_000n }))!;
    view.v = { enabled: true, gate, entry: null, room: betaRoom(gate, decodeBetaAllow(entryBuf({ dep: 250_000_000n }))), loaded: true };
    const { unmount } = render(<BetaGateStatus />);
    expect(screen.getByTestId("beta-status").textContent).toBe("You're on the beta list. You can deposit up to 750 USDC more (beta room left: 20,000 USDC).");
    unmount();
    view.v = { enabled: true, gate, entry: null, room: betaRoom(gate, null), loaded: true };
    render(<BetaGateStatus />);
    expect(screen.getByTestId("beta-status").getAttribute("data-listed")).toBe("0");
  });
});
