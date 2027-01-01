/** What the rows on the REAL programs share (no chain runs; needs the SDK's checkout and the program files, see way-out-walk.it.test.ts). The app's own sender is used throughout: only the network below it is replaced */
import { Keypair, Transaction, type Connection, type PublicKey, type TransactionInstruction, type VersionedTransaction } from "@solana/web3.js";
import { getTransactionDecoder } from "@solana/kit";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deploymentFromManifest, companions } from "@percolator/lean";
import { LeanAdapter } from "@/lib/engine/lean";
import type { AddonsContext } from "@/lib/engine/addons/context";
import { PROGRAM_LOADER, newSharesThere, programDataOf } from "@/lib/engine/addons/views/programs-now";
import { lockOf } from "@/lib/engine/addons/views/lock";
/* eslint-disable @typescript-eslint/no-explicit-any -- the SDK's test world is not in its package, so it has no types here */
type Any = any;
export const SDK = process.env.LEAN_SDK, U = 1_000_000n;
const at = (f: string) => import(/* @vite-ignore */ `${SDK}/test/e2e/${f}.ts`) as Promise<Any>;

/** a node's simulateTransaction: the world's own payer signs in the place of the wallet, which must not sign anything else in it */
const simulate = (w: Any) => async (tx: VersionedTransaction, o?: { accounts?: { addresses: string[] } }) => {
  const list = Transaction.populate(tx.message as never, []).instructions, t = new Transaction({ feePayer: w.payer.publicKey, recentBlockhash: w.svm.latestBlockhash() }).add(...list); t.sign(w.payer);
  const r = w.svm.simulateTransaction(getTransactionDecoder().decode(t.serialize()) as never), ok = typeof r.postAccounts === "function", after = ok ? r.postAccounts() as { address: string; data: Uint8Array }[] : [];
  return { value: { err: ok ? null : "failed", logs: [], accounts: o?.accounts?.addresses.map((k) => { const a = after.find((x) => x.address === k); return a ? { data: [Buffer.from(a.data).toString("base64"), "base64"] } : null; }) } };
};
/** for a file whose rows are about a pool made before the program update: it has no creator's lock, such pools are still on devnet, and the programs serve them by the rules of before. From this call on, the pools of the file's worlds carry none. The rows of a file that calls this say nothing about a locked pool: the creator's way out of one is locked-pool-exit.it.test.ts, a stake under its notice is stake-lock.it.test.ts */
let beforeTheLock = false;
export const poolsFromBeforeTheLock = (): void => { beforeTheLock = true; };
function takeTheLockOff(w: Any, cfg: PublicKey): void {
  const d = w.data(cfg) as Buffer;
  if (!lockOf(d)) throw new Error("the test world's pool has no lock to take off");
  d[6]! &= 0x7f; d.fill(0, 200, 232); w.setData(cfg, w.addons.riskController, d);
}
/** one market with its pool, three price servers and a node */
export async function realWorld(kind: "user" | "verified" = "user", price = 100n * U + 37n, /** what the pool of a user market starts with, quote atoms; not given = the world's own amount */ money?: bigint, /** of the trading fee; not given = three, the world's own */ parts?: 3 | 4) {
  const [{ LaunchWorld, ORDERS_DIR }, { OrderDesk }, { stackManifest }] = await Promise.all([at("launch-world"), at("order-desk"), at("manifest")]);
  const w: Any = new LaunchWorld(undefined, ORDERS_DIR); if (parts === 4) w.fourParts();
  const x: Any = kind === "verified" ? w.verified() : w.userMarket(money === undefined ? {} : { money });
  if (beforeTheLock && kind === "user") takeTheLockOff(w, x.keys.cfg);
  const wallet = Keypair.generate(); w.fund(wallet.publicKey);
  for (let i = 0; i < 5; i++) w.tick(x, price);
  const desk: Any = new OrderDesk(w, x); desk.price = price;
  const conn = desk.node(Object.assign(w.connection(), { getSignatureStatus: async () => ({ value: { slot: Number(w.slot) } }), simulateTransaction: simulate(w) })) as Connection;
  const deployment = deploymentFromManifest(stackManifest(w, { COIN: x })), lean = new LeanAdapter(conn, deployment);
  const ctx = { conn, lean, dep: { risk: { program: w.addons.riskController }, feedRelay: w.addons.feedRelay, launcher: { program: w.addons.launcher, cfg: w.lcfg.publicKey }, orderServers: desk.urls } } as unknown as AddonsContext;
  return { w, x, wallet, desk, conn, ctx, kind };
}
export type RealWorld = Awaited<ReturnType<typeof realWorld>>;
export const walletOf = (k: PublicKey) => ({ publicKey: k, signTransaction: async (t: Any) => t }) as Any;
/** what lib/tx's sendTx stands for: the instructions go to the programs, signed by whoever they name of `keys` */
export const deliver = (w: Any, keys: readonly Keypair[], refused?: (code: unknown) => void) => (ixs: unknown[], signers: unknown[]) => {
  const list = ixs as TransactionInstruction[], named = (k: Keypair) => list.some((q) => q.keys.some((m) => m.isSigner && m.pubkey.equals(k.publicKey)));
  const r = w.send(list, [...keys.filter(named), ...(signers as Keypair[])]) as { ok: boolean; code?: unknown }; if (!r.ok) refused?.(r.code); return r;
};
/** the market that `make` makes is under the split of four parts, as every launch on devnet is (the SDK's test world reads no setting for it) */
export async function inFourParts<T>(make: () => Promise<T>): Promise<T> {
  const { LaunchWorld } = (await at("launch-world")) as { LaunchWorld: { prototype: { userMarket: (...a: unknown[]) => unknown; fourParts: () => void } } };
  const was = LaunchWorld.prototype.userMarket;
  LaunchWorld.prototype.userMarket = function (this: typeof LaunchWorld.prototype, ...a: unknown[]) { this.fourParts(); return was.apply(this, a); };
  try { return await make(); } finally { LaunchWorld.prototype.userMarket = was; }
}
/** the liquidity share of the Launcher config that `s` launches under: 4,800 in four parts, 0 in three */
export const liquidityShare = (s: RealWorld): bigint => (s.w.data(s.w.lcfg.publicKey) as Buffer).readBigUInt64LE(440);
/** the length of a program's data account on devnet: 45 bytes and the program file that the world runs */
export const accountLength = (name: "launcher" | "risk_controller"): number => 45 + readFileSync(join(process.env.LEAN_ORDERS_ELF_DIR!, `${name}.so`)).length;
/** the page tells the build of the Launcher (and of the RiskController) by that length: without it a settled stake is not shown in full. LiteSVM keeps no such account, so the node says it, as devnet's does */
export async function sayTheBuilds(s: RealWorld): Promise<void> {
  const of = new Map([["launcher", s.ctx.dep.launcher!.program], ["risk_controller", s.ctx.dep.risk!.program]].map(([name, at]) => [programDataOf(at as PublicKey).toBase58(), accountLength(name as "launcher")]));
  (s.conn as unknown as Any)._rpcRequest = async (_m: string, [key]: [string]) => { const space = of.get(key); return { result: { value: space ? { owner: PROGRAM_LOADER.toBase58(), space } : null } }; };
  if (!(await newSharesThere(s.ctx))) throw new Error("the test world does not say which Launcher is there");
}
/** a seat with money, and a position when `qty` is not 0 */
export async function sitDown(s: RealWorld, money: bigint, qty: bigint, buys = true) {
  const { w, x, wallet, desk, conn } = s, po = companions.poolOrders, me = wallet.publicKey, account = Keypair.generate(), nacl = (await import("tweetnacl")).default;
  w.send([...po.newSeatIxs(x.keys, { wallet: me, portfolio: account.publicKey }), ...(await w.client.deposit({ portfolio: account.publicKey, depositor: me, sourceToken: w.tokenAccount(me, money), amount: money }))], [wallet, account]).must();
  if (qty) {
    const v = (await po.readSeat(conn, x.keys, me))!, o = { seat: v.address, seq: v.seq, qty, worst: buys ? desk.price * 2n : desk.price / 2n, buys, reduceOnly: false, madeSlot: w.slot as bigint, lastSlot: (w.slot as bigint) + 40n }, bytes = po.orderMessage(o);
    const r = desk.fill({ order: bytes.toString("base64"), sig: Buffer.from(nacl.sign.detached(bytes, wallet.secretKey)).toString("base64"), key: me.toBase58(), portfolio: account.publicKey.toBase58() }); if (!r.ok) throw new Error(`no fill: ${r.code}`);
  }
  return account.publicKey;
}
