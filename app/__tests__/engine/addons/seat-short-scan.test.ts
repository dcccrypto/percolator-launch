// @vitest-environment node
/** A scan that comes back short (lib/engine/scan.ts). The list that finds money in unlisted markets: first whole, then without the seat and without an error, as some nodes answer. */
import { expect, it } from "vitest";
import { Keypair, PublicKey, SYSVAR_CLOCK_PUBKEY } from "@solana/web3.js";
import { companions } from "@percolator/lean";
import { readLeft } from "@/components/lean/addons/ClosedSeats";
import { rcCfgBytes } from "./rc-bytes";
const k = () => Keypair.generate().publicKey, dex = k(), program = k(), wallet = k(), cfg = k(), [seat] = companions.poolOrders.deriveSeat(program, cfg, wallet);
const row = Buffer.alloc(companions.poolOrders.SEAT_SIZE); row.writeUInt32LE(0x54534c50, 0); row[4] = companions.poolOrders.deriveSeat(program, cfg, wallet)[1]; row[5] = 1; row.writeBigUInt64LE(7n, 8); wallet.toBuffer().copy(row, 16); cfg.toBuffer().copy(row, 48); k().toBuffer().copy(row, 80);
const clock = Buffer.alloc(40); clock.writeBigUInt64LE(1_000n, 0);
const accounts = new Map<string, { owner: PublicKey; data: Buffer; lamports: number }>([[seat.toBase58(), { owner: program, data: row, lamports: 1 }], [cfg.toBase58(), { owner: program, data: rcCfgBytes({ percolator: k(), dex, market: k(), lpPortfolio: k() }), lamports: 1 }], [SYSVAR_CLOCK_PUBKEY.toBase58(), { owner: k(), data: clock, lamports: 1 }]]);
let short = false;
const conn = { getProgramAccounts: async () => (short ? [] : [{ pubkey: seat, account: accounts.get(seat.toBase58()) }]), getMultipleAccountsInfo: async (l: PublicKey[]) => l.map((x) => accounts.get(x.toBase58()) ?? null), getAccountInfo: async (x: PublicKey) => accounts.get(x.toBase58()) ?? null, getSlot: async () => 1000 };
const ctx = { conn, dep: { risk: { program } }, lean: { deployment: { dex, programs: {} } } } as never;
it("INVARIANT: a seat that was found once is not dropped without a word when the node's next list is short", async () => {
  const seen = (r: { left: unknown[]; unread: number }) => r.left.length + r.unread; // shown, or said to be unreadable: either way the person hears of it
  expect(seen(await readLeft(ctx, wallet, new Set()))).toBe(1); // control
  short = true; expect(seen(await readLeft(ctx, wallet, new Set()))).toBe(1);
});
