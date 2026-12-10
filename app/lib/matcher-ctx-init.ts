/**
 * D2 (audit2/upstream U2): the matcher context is created and initialised in ONE transaction, with the
 * context keypair co-signing, so nobody can initialise it between create and init (upstream
 * percolator-match 2b47512 requires the context to sign its own init).
 *
 * Deployed wrapper: passes is_signer=false to the matcher CPI, and matcher 4bf14108 does not check it, so the
 * extra signer is harmless today. The next wrapper (wt-exitcap v16_program.rs:21670) forwards the signer flag
 * to the matcher CPI. Ship that wrapper before or with matcher 2b47512, otherwise 83 is refused.
 *
 * [createAccount(ctx), SetMatcherConfig (tag 68), InitMatcherCtx (tag 83)]. SetMatcherConfig only needs the
 * context KEY (not an initialised context) and must land before 83, so all three fit one transaction (the
 * batched launch path already does the same). The context is marked signer on 83 as well; the runtime
 * flag comes from the message.
 */
import { SystemProgram, type Keypair, type PublicKey, type TransactionInstruction } from "@solana/web3.js";
import {
  ACCOUNTS_INIT_MATCHER_CTX,
  ACCOUNTS_SET_MATCHER_CONFIG,
  buildAccountMetas,
  buildIx,
  encodeInitMatcherCtx,
  encodeSetMatcherConfig,
  MATCHER_CONTEXT_LEN,
} from "@percolatorct/sdk";

export interface MatcherCtxInitParams {
  programId: PublicKey;
  matcherProgramId: PublicKey;
  market: PublicKey;
  lpOwner: PublicKey;
  lpPortfolio: PublicKey;
  /** A fresh keypair: it signs the transaction. */
  ctxKp: Keypair;
  delegate: PublicKey;
  ctxRentLamports: number;
  setConfig: Parameters<typeof encodeSetMatcherConfig>[0];
  initArgs: Parameters<typeof encodeInitMatcherCtx>[0];
}

/** Compute budget for the combined transaction (create + 68 + 83; the batched path spends 800k on a larger bundle). */
export const MATCHER_CTX_INIT_CU = 400_000;

export function buildMatcherCtxCreateAndInitIxs(p: MatcherCtxInitParams): TransactionInstruction[] {
  const createCtx = SystemProgram.createAccount({
    fromPubkey: p.lpOwner,
    newAccountPubkey: p.ctxKp.publicKey,
    lamports: p.ctxRentLamports,
    space: MATCHER_CONTEXT_LEN,
    programId: p.matcherProgramId,
  });
  const setConfig = buildIx({
    programId: p.programId,
    keys: buildAccountMetas(ACCOUNTS_SET_MATCHER_CONFIG, {
      lpOwner: p.lpOwner, market: p.market, lpPortfolio: p.lpPortfolio,
      matcherProg: p.matcherProgramId, matcherCtx: p.ctxKp.publicKey, matcherDelegate: p.delegate,
    }),
    data: encodeSetMatcherConfig(p.setConfig),
  });
  const initKeys = buildAccountMetas(ACCOUNTS_INIT_MATCHER_CTX, {
    lpOwner: p.lpOwner, market: p.market, lpPortfolio: p.lpPortfolio,
    matcherCtx: p.ctxKp.publicKey, matcherProg: p.matcherProgramId, matcherDelegate: p.delegate,
  }).map((k) => (k.pubkey.equals(p.ctxKp.publicKey) ? { ...k, isSigner: true } : k));
  const init = buildIx({ programId: p.programId, keys: initKeys, data: encodeInitMatcherCtx(p.initArgs) });
  return [createCtx, setConfig, init];
}
