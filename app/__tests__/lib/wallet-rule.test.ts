// @vitest-environment node
/**
 * THE RULE (lib/tx.ts notTaken): once signed bytes went out again, or it is unclear what became of them, the app never opens the wallet again by
 * itself; the user presses again. Every sender of the app, inside the retry loop its page uses, against every answer of a busy or lagging RPC.
 * The last test fails when a file that asks for a signature or posts signed bytes is not in the table.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, SendTransactionError, Transaction, TransactionInstruction, type Connection } from "@solana/web3.js";

const net = vi.hoisted(() => ({ name: "devnet" }));
vi.mock("@/lib/config", async (orig) => ({ ...(await orig<object>()), getConfig: () => ({ network: net.name, rpcUrl: "https://api.devnet.solana.com" }), getNetwork: () => net.name }));

import { withTransientRetry } from "@/lib/errorMessages";
import { sendWithRetry } from "@/lib/engine/send";
import { signAndSendFirst } from "@/lib/engine/addons/launcher/open";
import { retryOnStaleFeed } from "@/lib/engine/addons/launcher/flows";
import { retryReduceOnStale } from "@/lib/engine/addons/views/rc";
import { markRefusedAfterSigning } from "@/lib/error-text";
import { isPortfolioIdRace } from "@/lib/first-trade";
import { sendWithUtilFeeRetry } from "@/lib/limits/trade-fee-resolve";
import { sendWithHarvestOn84, sendWithUpgradeRetry } from "@/lib/limits/earn-ixs";
import { withLossStaleRetry } from "@/lib/v21/loss-stale-retry";
import { sendWithRefreshRetry } from "@/lib/v22/trade-refresh-wire";
import { sendLegGroups } from "@/lib/trade-leg-groups";
import { broadcastSignedTx, buildBatchTx, sendTx, sendTxWaiting, signAllCompat } from "@/lib/tx";

const SIG_OK = "landed";
const BUSY = () => new Error('429 Too Many Requests:  {"jsonrpc":"2.0","error":{"code":429,"message":"rate limited"}}');
const refused = (why: string) => () => new SendTransactionError({ action: "send", signature: "", transactionMessage: `Transaction simulation failed: ${why}`, logs: [] });
const EXPIRED = refused("Blockhash not found");
const UNCLEAR = () => new Error("502 Bad Gateway: ");
/** codes the loops repeat when they are the FIRST answer: stale price (26, 27), same slot (22), loss stale (121) */
const program = (code: number) => refused(`Error processing Instruction 0: custom program error: 0x${code.toString(16)}`);

type Status = "never seen" | "unreadable" | "landed" | { failed: number };
interface Net { posts: number; opened: number; kp: Keypair; conn: Connection; wallet: { publicKey: Keypair["publicKey"]; signTransaction: (t: Transaction) => Promise<Transaction>; signAllTransactions: (t: Transaction[]) => Promise<Transaction[]> } }
function network(answers: (() => Error)[], status: Status, blockhashValid: boolean): Net {
  const kp = Keypair.generate(), n = { posts: 0, opened: 0, kp } as Net;
  const sign = (t: Transaction) => { t.partialSign(kp); return t; };
  n.wallet = { publicKey: kp.publicKey, signTransaction: async (t) => { n.opened++; return sign(t); }, signAllTransactions: async (ts) => { n.opened++; return ts.map(sign); } };
  n.conn = {
    rpcEndpoint: "https://api.devnet.solana.com",
    getRecentPrioritizationFees: async () => [], getBalance: async () => 1_000_000_000, getSlot: async () => 1, getBlockTime: async () => Math.floor(Date.now() / 1000),
    getLatestBlockhash: async () => ({ blockhash: Keypair.generate().publicKey.toBase58(), lastValidBlockHeight: 10 }),
    getBlockHeight: async () => 1, isBlockhashValid: async () => ({ value: blockhashValid }),
    simulateTransaction: async () => ({ value: { err: null, logs: [], unitsConsumed: 5_000 } }),
    sendRawTransaction: async () => { const f = answers[n.posts++]; if (f) throw f(); return SIG_OK; },
    // what is refused is never seen; a post that was answered with a signature is confirmed
    getSignatureStatuses: async ([s]: string[]) => {
      if (typeof status === "object") return { value: [{ confirmationStatus: "confirmed", err: { InstructionError: [0, { Custom: status.failed }] } }] };
      if (s === SIG_OK || status === "landed") return { value: [{ confirmationStatus: "confirmed", err: null }] };
      if (status === "unreadable") throw new Error("503 Service Unavailable: ");
      return { value: [null] };
    },
  } as unknown as Connection;
  return n;
}
const ix = () => new TransactionInstruction({ programId: Keypair.generate().publicKey, keys: [], data: Buffer.from([1]) });
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const plan = async () => ({ label: "buy", instructions: [ix()], signers: [] });
const engine = { isTransientError: (c: number | null) => c !== null, explainError: () => "refused" } as never;
const plain = (n: Net) => () => sendTx({ connection: n.conn, wallet: n.wallet, instructions: [ix()] });
const launchDeps = (n: Net) => ({ ctx: { conn: n.conn }, wallet: n.wallet, sleep }) as never;

/** every way a page sends, with the loop around it */
const failedWith = (code: number) => (e: unknown): boolean => new RegExp(`Custom[^0-9]*${code}\\b|0x${code.toString(16)}\\b`).test(String((e as Error)?.message));
const SENDERS: Record<string, (n: Net) => Promise<unknown>> = {
  "sendTx": (n) => plain(n)(),
  "sendTx, waiting for a price (sendTxWaiting)": (n) => sendTxWaiting({ connection: n.conn, wallet: n.wallet, instructions: [ix()], keepWaiting: true }),
  "ticket and close (withTransientRetry)": (n) => withTransientRetry(plain(n), { maxRetries: 2, delayMs: 3_000 }),
  "ticket, stale positions (withLossStaleRetry)": (n) => withLossStaleRetry(plain(n), {}),
  "ticket, refresh race (sendWithRefreshRetry)": (n) => sendWithRefreshRetry(async () => [ix()], (ixs) => sendTx({ connection: n.conn, wallet: n.wallet, instructions: ixs }), sleep),
  "ticket, busy-side fee (sendWithUtilFeeRetry)": (n) => sendWithUtilFeeRetry(() => plain(n)()),
  "earn, harvest first (sendWithHarvestOn84)": (n) => sendWithHarvestOn84({ build: async () => [ix()], send: () => plain(n)(), isHarvestPendingRefusal: failedWith(84) }),
  "earn, program upgraded (sendWithUpgradeRetry)": (n) => sendWithUpgradeRetry(() => plain(n)(), failedWith(91)),
  "Lean trade, deposit, withdraw, earn (sendWithRetry)": (n) => sendWithRetry({ adapter: engine, connection: n.conn, wallet: n.wallet, plan, sleep }),
  "Lean close and reduce (retryReduceOnStale)": (n) => retryReduceOnStale(true, () => sendWithRetry({ adapter: { ...(engine as object), isTransientError: () => false } as never, connection: n.conn, wallet: n.wallet, plan, sleep }), async () => {}),
  "Lean launch, two approvals (signAndSendFirst in retryOnStaleFeed)": (n) =>
    retryOnStaleFeed(() => signAndSendFirst(launchDeps(n), [{ label: "open", instructions: [ix()], signers: [] }], () => {})({ connection: n.conn, wallet: n.wallet, plan: { label: "price", instructions: [ix()], signers: [] } } as never), undefined, { sleep, cancelled: () => false }),
  "orders of 3+ legs (sendLegGroups in the ticket's loop)": (n) => withTransientRetry(() => sendLegGroups({ legs: [1, 2, 3], buildGroupIxs: () => [ix()] }, {
    simulate: async () => ({ err: null, logs: [], consumed: 5_000, simulated: true }) as never, refusal: () => new Error("refused"),
    buildTx: (instructions, computeUnits) => buildBatchTx({ instructions, computeUnits, priorityFeeMicroLamports: 1, blockhash: Keypair.generate().publicKey.toBase58(), feePayer: n.kp.publicKey }),
    signAll: (txs) => signAllCompat(n.wallet, txs), broadcast: (tx) => broadcastSignedTx(n.conn, tx),
  }), { maxRetries: 2, delayMs: 3_000 }),
};

const AFTER_A_RESEND: [string, (() => Error)[]][] = [
  ["only rate limits", Array(60).fill(BUSY)],
  ["a rate limit, then Blockhash not found", [BUSY, EXPIRED]],
  ["3 rate limits, then Blockhash not found", [BUSY, BUSY, BUSY, EXPIRED]],
  ...[19, 22, 26, 27, 121].map((c): [string, (() => Error)[]] => [`a rate limit, then program refusal ${c}`, [BUSY, program(c)]]),
];
const UNCLEAR_ANSWERS: [string, (() => Error)[]][] = [["no clear answer", [UNCLEAR]], ["a rate limit, then no clear answer", [BUSY, UNCLEAR]]];

async function run(send: (n: Net) => Promise<unknown>, n: Net): Promise<{ ok?: unknown; error?: Error }> {
  let out: { ok?: unknown; error?: Error } | undefined;
  send(n).then((ok) => { out = { ok }; }, (error) => { out = { error }; });
  for (let i = 0; i < 2_000 && !out; i++) await vi.advanceTimersByTimeAsync(250);
  if (!out) throw new Error("did not settle");
  return out;
}

describe.each(Object.entries(SENDERS))("%s", (_name, send) => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  for (const [answer, answers] of AFTER_A_RESEND) for (const status of ["never seen", "unreadable"] as const) for (const valid of [true, false]) {
    it(`${answer}; status ${status}; blockhash called ${valid ? "valid" : "expired"}: one approval, and the busy error within 16 s`, async () => {
      const n = network(answers, status, valid), t0 = Date.now();
      const r = await run(send, n);
      expect(n.opened).toBe(1);
      expect(r.error?.message).toMatch(/429 Too Many Requests: the network did not take this transaction/);
      expect(Date.now() - t0).toBeLessThan(16_000);
    });
  }
  for (const [answer, answers] of UNCLEAR_ANSWERS) for (const status of ["never seen", "unreadable"] as const) for (const valid of [true, false]) {
    it(`${answer}; status ${status}; blockhash called ${valid ? "valid" : "expired"}: one approval, one transaction, "may still land"`, async () => {
      const n = network(answers, status, valid);
      const r = await run(send, n);
      expect(n.opened).toBe(1);
      expect(n.posts).toBe(answers.length); // never posted again after an unclear answer
      expect(r.error?.message).toMatch(/may still land/);
    });
  }
  // the codes the loops repeat when they are a refusal BEFORE anything went out: here the transaction went out (again, or unclear) and then failed on chain
  for (const code of [22, 26, 27, 84, 91, 98, 106, 121, 126, 300]) for (const [answer, answers] of [["a rate limit, then taken", [BUSY]], ["a rate limit, then Blockhash not found", [BUSY, EXPIRED]], ["no clear answer", [UNCLEAR]]] as [string, (() => Error)[]][]) {
    it(`${answer}, and it failed on chain with ${code}: one approval, and the reason is shown`, async () => {
      const n = network(answers, { failed: code }, true);
      const r = await run(send, n);
      expect(n.opened).toBe(1);
      expect(JSON.stringify([r.error?.message, String((r.error as { cause?: unknown } | undefined)?.cause)])).toMatch(new RegExp(`Custom[^0-9]*${code}\\b`));
    });
  }
  it("a rate limit, then taken: one approval, done", async () => {
    const n = network([BUSY], "never seen", true);
    expect((await run(send, n)).error).toBeUndefined();
    expect(n.opened).toBe(1);
  });
  it.each([["Blockhash not found", [BUSY, EXPIRED]], ["no clear answer", [UNCLEAR]]])("%s, but the first transaction is on chain: one approval, done", async (_a, answers) => {
    const n = network(answers, "landed", false);
    expect((await run(send, n)).error).toBeUndefined();
    expect(n.opened).toBe(1);
  });
});

describe("what still repeats by itself: a definite refusal of the first post, nothing re-sent", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  it.each(["sendTx", "ticket and close (withTransientRetry)", "Lean trade, deposit, withdraw, earn (sendWithRetry)", "Lean launch, two approvals (signAndSendFirst in retryOnStaleFeed)"])("%s: an expired transaction is signed once more", async (name) => {
    const n = network([EXPIRED], "never seen", false);
    expect((await run(SENDERS[name], n)).error).toBeUndefined();
    expect(n.opened).toBe(2);
  });
});

describe("the wallet that signs and sends by itself", () => {
  beforeEach(() => { vi.useFakeTimers(); net.name = "mainnet"; });
  afterEach(() => { vi.useRealTimers(); net.name = "devnet"; });
  it.each([["a rate limit", BUSY, /429/], ["no clear answer", UNCLEAR, /may still land/], ["an expired transaction", () => new Error("Blockhash not found"), /may still land/]])("%s: opened once", async (_n, fail, says) => {
    const n = network([], "never seen", true), open = vi.fn(async () => { throw fail(); });
    const r = await run(() => withTransientRetry(() => sendTx({ connection: n.conn, wallet: { ...n.wallet, signAndSendTransaction: open } as never, instructions: [ix()] }), { maxRetries: 2, delayMs: 3_000 }), n);
    expect(open).toHaveBeenCalledTimes(1);
    expect(r.error?.message).toMatch(says);
  });
});

/**
 * Who asks for a signature or posts signed bytes, and why the rule holds there. A new file fails the test below: send through sendTx or
 * broadcastSignedTx, add its loop to SENDERS above (or a test of the hook), then add the file here.
 */
const FILES: Record<string, string> = {
  "lib/tx.ts": "the rule itself; the table above",
  "lib/engine/addons/launcher/open.ts": "the table above",
  "lib/tx-v1/user-bundle.ts": "one post, no loop: __tests__/lib/tx-v1/user-bundle.test.ts",
  "lib/tx-v1/wallet-raw-signer.ts": "signs only",
  "lib/launch-single-tx/deps.ts": "one post; a launch that vanished asks the user: __tests__/hooks/useCreateMarket.single-tx.test.ts",
  "lib/tx-v1/rpc.ts": "one post, no loop (its callers: user-bundle.ts, deps.ts)",
  "lib/privy-batch-sign.ts": "signs only",
  "lib/v21/sdk/txv1.ts": "SDK copy, used through user-bundle.ts and deps.ts",
  "lib/e2e/test-wallet.ts": "test wallet",
  "components/providers/PrivyProviderClient.tsx": "the wallet itself",
  "components/providers/WalletAdapterProviderClient.tsx": "the wallet itself; its sign-and-send goes through sendTx",
  "hooks/useTrade.ts": "3+ legs: the table above",
  "hooks/useCreateMarket.ts": "__tests__/hooks/useCreateMarket.v22-wizard-wire.test.ts",
  "hooks/useReclaimSlabRent.ts": "__tests__/hooks/useReclaimSlabRent.test.ts",
  "hooks/useInsuranceLP.ts": "broadcastSignedTx, no loop",
  "hooks/useMintPositionNft.ts": "broadcastSignedTx, no loop",
  "hooks/useClaimCreatorFees.ts": "broadcastSignedTx, no loop",
  "hooks/useCloseMarket.ts": "broadcastSignedTx, no loop",
  "hooks/useStaleResolve.ts": "broadcastSignedTx, no loop",
  "hooks/useResolvedExit.ts": "broadcastSignedTx, no loop",
  "hooks/useTransferPositionNft.ts": "broadcastSignedTx, no loop",
  "app/devnet-mint/devnet-mint-content.tsx": "one post without preflight, no loop",
};
it("every file that asks for a signature or posts signed bytes is in the table", () => {
  const files = execFileSync("grep", ["-rlE", String.raw`\.(signTransaction|signAllTransactions|signAndSendTransaction|sendRawTransaction)\(|\b(signAllCompat|broadcastSignedTx|sendSignedBytes|sendV1ViaProxy)\(`, "lib", "hooks", "components", "app", "--include=*.ts", "--include=*.tsx"], { encoding: "utf8" })
    .trim().split("\n").filter((f) => !/^app\/api\/|^lib\/server-/.test(f)); // the server signs with its own keys: no wallet
  expect(files.sort()).toEqual(Object.keys(FILES).sort());
  // signed bytes are posted by the shared send only; the others are named above
  const raw = files.filter((f) => /\.sendRawTransaction\(/.test(readFileSync(f, "utf8")));
  expect(raw.sort()).toEqual(["app/devnet-mint/devnet-mint-content.tsx", "components/providers/WalletAdapterProviderClient.tsx", "lib/tx.ts", "lib/v21/sdk/txv1.ts"]);
  for (const why of Object.values(FILES)) for (const t of why.match(/__tests__\/\S+\.tsx?/g) ?? []) expect(existsSync(t), t).toBe(true);
});

describe("the first trade's one repeat (somebody else took the account number)", () => {
  it("only for an answer to a transaction that went out once", () => {
    const e = () => new Error('Transaction failed: {"InstructionError":[3,{"Custom":16}]}');
    expect(isPortfolioIdRace(e())).toBe(true);
    expect(isPortfolioIdRace(markRefusedAfterSigning(e()))).toBe(false);
  });
});
