// @vitest-environment node
// aw2-app-crowd-1225-01: a claim whose transaction never left this server counts against nobody (no hour, no address, no wallet hold).
import { describe, it, expect, beforeEach, afterAll, beforeAll } from "vitest";
import { createServer, type Server } from "node:http";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import { MINT_SIZE, MintLayout, TOKEN_PROGRAM_ID } from "@solana/spl-token";
import {
  claim,
  resetFaucetLimiter,
  resetGlobalCap,
  resetIpCap,
  FAUCET_SOL_FLOOR_LAMPORTS,
  UNCONFIRMED_HOLD_MS,
} from "@/app/api/lean/faucet/core";
import { sendAndConfirmServerTx } from "@/lib/server-rpc";
import { DEVNET_GENESIS_HASH } from "@/lib/server-sol-faucet";

function encodeMint(authority: PublicKey, decimals = 6): string {
  const buf = new Uint8Array(MINT_SIZE);
  const view = new DataView(buf.buffer);
  view.setUint32(0, 1, true); // mintAuthorityOption = 1
  buf.set(authority.toBytes(), 4);
  view.setBigUint64(36, 1_000_000_000_000n, true); // supply
  buf[44] = decimals;
  buf[45] = 1; // isInitialized
  view.setUint32(46, 0, true); // freezeAuthorityOption = 0
  return Buffer.from(buf).toString("base64");
}

describe("aw2-crowd-01: Faucet RPC outage permanently burns 1h global cap, 24h IP cap, and 10m wallet lock", () => {
  const faucetKey = Keypair.generate();
  const mintKey = Keypair.generate().publicKey;
  let server: Server;
  let rpcUrl: string;
  let failSendStage = false;
  let blockhashCalls = 0;
  let sendTxCalls = 0;
  let sigSeq = 0;

  beforeAll(async () => {
    const mintB64 = encodeMint(faucetKey.publicKey, 6);
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
          id: unknown;
          method: string;
          params?: unknown[];
        };
        const ok = (result: unknown) => {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
        };
        if (body.method === "getGenesisHash") return ok(DEVNET_GENESIS_HASH);
        if (body.method === "getAccountInfo") {
          const pk = String(body.params?.[0] ?? "");
          if (pk === mintKey.toBase58()) {
            return ok({
              context: { slot: 100 },
              value: {
                data: [mintB64, "base64"],
                executable: false,
                lamports: 1_461_600,
                owner: TOKEN_PROGRAM_ID.toBase58(),
                rentEpoch: 0,
              },
            });
          }
          return ok({ context: { slot: 100 }, value: null });
        }
        if (body.method === "getSignaturesForAddress") return ok([]);
        if (body.method === "getMultipleAccounts") return ok({ context: { slot: 100 }, value: (body.params?.[0] as string[]).map(() => null) });
        if (body.method === "getMinimumBalanceForRentExemption") return ok(890_880);
        if (body.method === "getBalance") {
          const pk = String(body.params?.[0] ?? "");
          const bal = pk === faucetKey.publicKey.toBase58() ? Number(FAUCET_SOL_FLOOR_LAMPORTS) + 10_000_000_000 : 0;
          return ok({ context: { slot: 100 }, value: bal });
        }
        if (body.method === "getLatestBlockhash") {
          blockhashCalls++;
          if (failSendStage) {
            res.writeHead(503, { "content-type": "text/plain" });
            res.end("Service Unavailable");
            return;
          }
          return ok({ context: { slot: 100 }, value: { blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 500 } });
        }
        if (body.method === "sendTransaction") {
          sendTxCalls++;
          const sig = `${Keypair.generate().publicKey.toBase58()}${Keypair.generate().publicKey.toBase58()}`.slice(0, 88);
          sigSeq++;
          return ok(sig);
        }
        if (body.method === "getSignatureStatuses") {
          return ok({ context: { slot: 101 }, value: [{ slot: 101, confirmations: 1, err: null, confirmationStatus: "confirmed" }] });
        }
        ok(null);
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    rpcUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  beforeEach(() => {
    resetFaucetLimiter();
    resetGlobalCap();
    resetIpCap();
    failSendStage = false;
    blockhashCalls = 0;
    sendTxCalls = 0;
    sigSeq = 0;
    process.env.NEXT_PUBLIC_LEAN_CLUSTER = "devnet";
    process.env.NEXT_PUBLIC_DEFAULT_NETWORK = "devnet";
    process.env.LEAN_FAUCET_MINT = mintKey.toBase58();
    process.env.LEAN_FAUCET_MAX_PER_HOUR = "60";
    process.env.LEAN_FAUCET_MAX_PER_IP_24H = "5";
  });

  it("control: when RPC is healthy, honest visitors claim successfully and receive test USDC", async () => {
    const conn = new Connection(rpcUrl, { commitment: "confirmed", disableRetryOnRateLimit: true });
    const w1 = Keypair.generate().publicKey.toBase58();
    const w2 = Keypair.generate().publicKey.toBase58();
    const t0 = 1_700_000_000_000;

    const r1 = await claim(conn, faucetKey, w1, mintKey.toBase58(), (c, tx, k) => sendAndConfirmServerTx(c, tx, [k], { timeoutMs: 3000 }), t0, { durable: true, ip: "198.51.100.1" });
    const r2 = await claim(conn, faucetKey, w2, mintKey.toBase58(), (c, tx, k) => sendAndConfirmServerTx(c, tx, [k], { timeoutMs: 3000 }), t0 + 1000, { durable: true, ip: "198.51.100.2" });

    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(sendTxCalls).toBe(2);
  });

  it("repro-A: 60 visitors clicking faucet during a 1-min RPC outage (0 txs sent) permanently lock out ALL new users for 59 minutes after RPC heals", async () => {
    const conn = new Connection(rpcUrl, { commitment: "confirmed", disableRetryOnRateLimit: true });
    const t0 = 1_700_000_000_000;
    failSendStage = true;

    // 60 new visitors from 60 distinct IPs try faucet during 1-minute RPC outage
    const duringOutage = await Promise.all(
      Array.from({ length: 60 }, (_, i) => {
        const w = Keypair.generate().publicKey.toBase58();
        return claim(
          conn,
          faucetKey,
          w,
          mintKey.toBase58(),
          (c, tx, k) => sendAndConfirmServerTx(c, tx, [k], { maxSendAttempts: 1, timeoutMs: 2000 }),
          t0 + i * 100,
          { durable: true, ip: `203.0.113.${i + 1}` },
        );
      }),
    );
    expect(duringOutage.every((r) => !r.ok && r.status === 502)).toBe(true);
    // ZERO transactions were ever signed or broadcast (failed at getLatestBlockhash)
    expect(sendTxCalls).toBe(0);

    // 1 minute later, RPC recovers completely!
    failSendStage = false;
    const honestWallet = Keypair.generate().publicKey.toBase58();
    const afterRecovery = await claim(
      conn,
      faucetKey,
      honestWallet,
      mintKey.toBase58(),
      (c, tx, k) => sendAndConfirmServerTx(c, tx, [k], { timeoutMs: 3000 }),
      t0 + 60_000,
      { durable: true, ip: "198.51.100.99" },
    );

    // EXPECTED: after RPC heals (and 0 grants were actually made), visitor #61 succeeds!
    // ACTUAL: fails with 429 "the faucet is busy; try again later" for the next 59 minutes!
    expect(afterRecovery).toMatchObject({ ok: true });
  });

  it("repro-B: 1 user retrying 5 times during a 1-min outage (0 txs sent) is IP-banned for 24h and wallet-locked for 10m after RPC heals", async () => {
    const conn = new Connection(rpcUrl, { commitment: "confirmed", disableRetryOnRateLimit: true });
    const t0 = 1_700_000_000_000;
    failSendStage = true;

    const firstWallet = Keypair.generate().publicKey.toBase58();
    // 5 failed attempts from one IP (e.g. 5 family/office users or 5 retries across wallets) during outage
    for (let i = 0; i < 5; i++) {
      const w = i === 0 ? firstWallet : Keypair.generate().publicKey.toBase58();
      const r = await claim(
        conn,
        faucetKey,
        w,
        mintKey.toBase58(),
        (c, tx, k) => sendAndConfirmServerTx(c, tx, [k], { maxSendAttempts: 1, timeoutMs: 2000 }),
        t0 + i * 1000,
        { durable: true, ip: "198.51.100.42" },
      );
      expect(r.ok).toBe(false);
      expect(r.status).toBe(502);
    }
    expect(sendTxCalls).toBe(0);

    // RPC heals 1 minute later
    failSendStage = false;

    // Same wallet retries 2 min later: locked for UNCONFIRMED_HOLD_MS (10 min) even though nothing was sent!
    const retryWallet = await claim(
      conn,
      faucetKey,
      firstWallet,
      mintKey.toBase58(),
      (c, tx, k) => sendAndConfirmServerTx(c, tx, [k], { timeoutMs: 3000 }),
      t0 + 120_000,
      { durable: true, ip: "198.51.100.43" },
    );

    // Same IP with fresh wallet tries 15 minutes later (past UNCONFIRMED_HOLD_MS): banned for 24 hours!
    const retryIp = await claim(
      conn,
      faucetKey,
      Keypair.generate().publicKey.toBase58(),
      mintKey.toBase58(),
      (c, tx, k) => sendAndConfirmServerTx(c, tx, [k], { timeoutMs: 3000 }),
      t0 + UNCONFIRMED_HOLD_MS + 60_000,
      { durable: true, ip: "198.51.100.42" },
    );

    expect(retryWallet).toMatchObject({ ok: true });
    expect(retryIp).toMatchObject({ ok: true });
  });
});
