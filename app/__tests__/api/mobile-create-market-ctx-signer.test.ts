// @vitest-environment node

/**
 * Matcher ctx must sign its own init (upstream percolator-match 2b47512, front-run fix).
 * With a client-supplied `matcher_ctx` pubkey, TX2 creates the ctx with a plain
 * createAccount (ctx = signer) and initialises it in the same transaction.
 * The server stays keyless: the client holds the ctx keypair and co-signs.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Connection, Keypair, SystemInstruction, SystemProgram, Transaction } from '@solana/web3.js';
import { NextRequest } from 'next/server';

vi.mock('@/lib/get-client-ip', () => ({ getClientIp: () => '127.0.0.1' }));
vi.mock('@/lib/create-market-rate-limit', () => ({
  checkCreateMarketRateLimit: async () => ({ allowed: true, retryAfterSecs: 0 }),
  CREATE_MARKET_RATE_LIMIT: 5,
}));
vi.mock('@sentry/nextjs', () => ({ captureException: vi.fn() }));

import { POST } from '@/app/api/mobile/create-market/route';

const TAG_INIT_MATCHER_CTX = 83;

async function call(extra: Record<string, unknown>) {
  const deployerKp = Keypair.generate();
  const req = new NextRequest('http://localhost/api/mobile/create-market', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      deployer: deployerKp.publicKey.toBase58(),
      mint: Keypair.generate().publicKey.toBase58(),
      tier: 'small',
      name: 'Ctx Signer',
      oracle_mode: 'admin',
      initial_price_e6: '1000000',
      ...extra,
    }),
  });
  const res = await POST(req);
  const text = await res.text();
  return { res, text, deployerKp };
}

describe('mobile create-market: matcher ctx co-signs its init', () => {
  const originalNetwork = process.env.NEXT_PUBLIC_DEFAULT_NETWORK;
  beforeEach(() => {
    process.env.NEXT_PUBLIC_DEFAULT_NETWORK = 'devnet';
    vi.spyOn(Connection.prototype, 'getLatestBlockhash').mockResolvedValue({
      blockhash: Keypair.generate().publicKey.toBase58(),
      lastValidBlockHeight: 999_999,
    });
    vi.spyOn(Connection.prototype, 'getMinimumBalanceForRentExemption').mockResolvedValue(1_000_000);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    if (originalNetwork === undefined) delete process.env.NEXT_PUBLIC_DEFAULT_NETWORK;
    else process.env.NEXT_PUBLIC_DEFAULT_NETWORK = originalNetwork;
  });

  it('TX2: ctx is a signer, created (not seeded) and initialised in one tx, fits the size limit', async () => {
    const ctxKp = Keypair.generate();
    const { res, text, deployerKp } = await call({ matcher_ctx: ctxKp.publicKey.toBase58() });
    expect(res.status, text).toBe(200);
    const body = JSON.parse(text);
    const tx2 = Transaction.from(Buffer.from(body.unsigned_txs[2], 'base64'));

    // ctx and deployer are the two required signers; the server signed nothing
    const signers = tx2.signatures.map((s) => s.publicKey.toBase58()).sort();
    expect(signers).toEqual([ctxKp.publicKey.toBase58(), deployerKp.publicKey.toBase58()].sort());
    expect(tx2.signatures.every((s) => s.signature === null)).toBe(true);

    // plain createAccount for the ctx, no seed derivation
    const creates = tx2.instructions.filter(
      (ix) => ix.programId.equals(SystemProgram.programId) && ix.data.readUInt32LE(0) === 0,
    );
    expect(creates).toHaveLength(1);
    const dec = SystemInstruction.decodeCreateAccount(creates[0]);
    expect(dec.newAccountPubkey.toBase58()).toBe(ctxKp.publicKey.toBase58());
    expect(tx2.instructions.some((ix) => ix.programId.equals(SystemProgram.programId) && ix.data.readUInt32LE(0) === 3)).toBe(false);

    // the same tx initialises it (wrapper tag 83) with the ctx in its accounts
    const init = tx2.instructions.find(
      (ix) => !ix.programId.equals(SystemProgram.programId) && ix.data[0] === TAG_INIT_MATCHER_CTX,
    );
    expect(init, 'tag 83 InitMatcherCtx in the same tx').toBeDefined();
    expect(init!.keys.some((k) => k.pubkey.equals(ctxKp.publicKey))).toBe(true);

    // the client keypair + deployer sign; survives a blockhash refresh; under 1232 bytes
    tx2.recentBlockhash = Keypair.generate().publicKey.toBase58();
    tx2.partialSign(ctxKp);
    tx2.partialSign(deployerKp);
    expect(tx2.verifySignatures()).toBe(true);
    expect(tx2.serialize().length).toBeLessThanOrEqual(1232);
  });

  it('refuses a request with no matcher_ctx (the seeded deployer-only ctx is gone): 400, update the app', async () => {
    const { res, text } = await call({});
    expect(res.status).toBe(400);
    expect(JSON.parse(text)).toEqual({ error: 'update the app: matcher ctx keypair required' });
  });

  it('rejects an invalid matcher_ctx', async () => {
    const { res } = await call({ matcher_ctx: 'not-a-key' });
    expect(res.status).toBe(400);
  });

  it('rejects matcher_ctx equal to the deployer', async () => {
    const kp = Keypair.generate();
    const req = new NextRequest('http://localhost/api/mobile/create-market', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deployer: kp.publicKey.toBase58(), matcher_ctx: kp.publicKey.toBase58(), mint: Keypair.generate().publicKey.toBase58(), name: 'x x x' }),
    });
    expect((await POST(req)).status).toBe(400);
  });
});
