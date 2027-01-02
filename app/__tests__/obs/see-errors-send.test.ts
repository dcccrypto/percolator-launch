// @vitest-environment node
/** The report beside a send: it never delays, repeats or stops one, never throws into it, and carries no key, signed bytes or unsent signature. */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Keypair, Transaction, TransactionInstruction } from "@solana/web3.js";
import bs58 from "bs58";

vi.mock("@/lib/config", () => ({ getConfig: () => ({ network: "devnet", rpcUrl: "https://api.devnet.solana.com" }), getNetwork: () => "devnet" }));

import { sendTx } from "@/lib/tx";
import { notePress } from "@/lib/obs/report/client";
import { noteTxFailure, txFailure } from "@/lib/obs/report/press";

const SIG = bs58.encode(new Uint8Array(64).fill(7));
const PROG = Keypair.generate().publicKey;
const ix = () => new TransactionInstruction({ programId: PROG, keys: [], data: Buffer.from([9]) });

function chain(over: Record<string, unknown> = {}) {
  const kp = Keypair.generate();
  const conn = {
    rpcEndpoint: "https://api.devnet.solana.com",
    getRecentPrioritizationFees: vi.fn().mockResolvedValue([]),
    getBalance: vi.fn().mockResolvedValue(1_000_000_000),
    getLatestBlockhash: vi.fn().mockResolvedValue({ blockhash: "11111111111111111111111111111111", lastValidBlockHeight: 1e7 }),
    getBlockHeight: vi.fn().mockResolvedValue(1),
    simulateTransaction: vi.fn(async () => ({ value: { err: null as unknown, logs: [] as string[], unitsConsumed: 1_000 } })),
    sendRawTransaction: vi.fn(async () => SIG),
    getSignatureStatuses: vi.fn().mockResolvedValue({ value: [{ confirmationStatus: "confirmed", err: null }] }),
    ...over,
  };
  const wallet = { publicKey: kp.publicKey, signTransaction: vi.fn(async (tx: Transaction) => { tx.partialSign(kp); return tx; }) };
  return { conn, wallet, send: () => sendTx({ connection: conn as never, wallet, instructions: [ix()] }) };
}
const refusing = () => chain({ simulateTransaction: vi.fn(async () => ({ value: { err: { InstructionError: [0, { Custom: 16 }] }, logs: ["Program log: custom program error: 0x10"], unitsConsumed: 1 } })) });

let page: Record<string, any>;
const recorded = (): any[] => [...(page.__percObs?.entries.values() ?? [])].map((x: any) => x.ev);
const stubPage = () => {
  page = { location: { pathname: "/trade" } };
  vi.stubGlobal("window", page);
};
beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_LEAN_ERROR_FALLBACK", "1");
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => {}))); // our own site never answers
  stubPage();
  vi.spyOn(console, "warn").mockImplementation(() => {}); vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => { clearTimeout(page.__percObs?.timer); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

const outcome = async (run: () => Promise<string>) => run().then((sig) => ({ sig }), (e: Error) => ({ name: e.name, message: e.message }));
const counts = (c: ReturnType<typeof chain>) => ({ signed: c.wallet.signTransaction.mock.calls.length, sent: c.conn.sendRawTransaction.mock.calls.length, simulated: c.conn.simulateTransaction.mock.calls.length });

describe("a report beside a send", () => {
  it("send-1 never delays: the failure comes back with nothing asked of the network", async () => {
    const c = refusing();
    await expect(c.send()).rejects.toThrow();
    expect(recorded()).toHaveLength(1);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("send-2 never repeats or stops one: same signing, sending and answer with reporting on and off", async () => {
    for (const make of [() => chain(), refusing]) {
      const on = make(), saidOn = await outcome(on.send);
      vi.stubEnv("NEXT_PUBLIC_LEAN_ERROR_FALLBACK", "");
      const off = make(), saidOff = await outcome(off.send);
      vi.stubEnv("NEXT_PUBLIC_LEAN_ERROR_FALLBACK", "1");
      expect(saidOn).toEqual(saidOff);
      expect(counts(on)).toEqual(counts(off));
    }
  });

  it("send-3 never throws into it: a broken reporter and odd error values change nothing", async () => {
    Object.defineProperty(page, "__percObs", { get: () => { throw new Error("reporter broken"); }, configurable: true });
    await expect(chain().send()).resolves.toBe(SIG);
    await expect(refusing().send()).rejects.not.toThrow("reporter broken");
    const hostile = new Proxy({}, { get: () => { throw new Error("no"); } });
    for (const e of [null, undefined, 0, "text", Object.create(null), hostile, { message: "x", logs: [Object.create(null)] }]) {
      expect(() => txFailure(e)).not.toThrow();
      expect(() => noteTxFailure(e)).not.toThrow();
      expect(() => notePress({ action: "seat:buy", msg: "m", code: Object.create(null) })).not.toThrow();
    }
    delete page.__percObs;
  });

  it("send-4 carries no key, no signed bytes, no signature of an unsent transaction, and no full address", () => {
    const secret = bs58.encode(Keypair.generate().secretKey), wire = Buffer.from(Keypair.generate().secretKey).toString("base64").repeat(3);
    const bytes = JSON.stringify([...Keypair.generate().secretKey]), owner = Keypair.generate().publicKey.toBase58();
    const msg = `nothing was sent for 250 USDC of ${owner}: key ${secret} wire ${wire} bytes ${bytes}`;
    noteTxFailure(Object.assign(new Error(msg), { signature: SIG, logs: [`Program log: ${secret}`] }));
    const [ev] = recorded(), all = JSON.stringify(ev);
    for (const x of [secret, wire.slice(0, 60), bytes.slice(1, 40), owner, SIG]) expect(all).not.toContain(x);
    expect(all).toContain(`${owner.slice(0, 4)}…${owner.slice(-4)}`);
    expect(ev.sig).toBeUndefined();
  });

  it("send-5 keeps the id of a transaction that did go out: it is what finds it on chain", () => {
    noteTxFailure(Object.assign(new Error(`Transaction confirmation timeout. Check explorer: ${SIG}`), { signature: SIG }));
    noteTxFailure(Object.assign(new Error("the node stopped answering"), { signature: bs58.encode(new Uint8Array(64).fill(9)) }));
    expect(recorded().map((e) => e.sig)).toEqual([SIG, bs58.encode(new Uint8Array(64).fill(9))]);
  });
});
