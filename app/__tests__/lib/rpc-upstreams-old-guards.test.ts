// @vitest-environment node
// RPC proxy upstreams (lib/rpc-upstreams.ts): failover, re-sends and keeping RPC keys out of answers and logs.
// Cases from pull request #3959, plus one for a send that fails for an unknown reason. All hosts and keys are fake.
import { afterEach, describe, expect, it, vi } from "vitest";
import bs58 from "bs58";
import {
  CLUSTER_GENESIS,
  UpstreamPool,
  UpstreamUnavailableError,
  __setSharedUpstreamPoolForTest,
  buildUpstreams,
  isQuotaBody,
  redactJson,
  redactText,
  safeErrorText,
  secretsOf,
  sendTransactionSignature,
  type UpstreamSpec,
} from "@/lib/rpc-upstreams";

const PRIMARY_URL = "https://devnet.primary-rpc.test/v1/?api-key=PRIMARYKEY-0123456789";
const FB1 = "https://rpc.fallback-one.test/SECRETPATHTOKEN1234567890";
const FB2 = "https://rpc.fallback-two.test/?token=FALLBACKTWOKEY12345";
const G = CLUSTER_GENESIS.devnet;
const REQ = { jsonrpc: "2.0", id: 7, method: "getSlot", params: [] };
const ENV = { DEVNET_RPC_FALLBACK_URLS: `${FB1},${FB2}` } as unknown as NodeJS.ProcessEnv;
const mk = (env = ENV) => buildUpstreams("devnet", { url: PRIMARY_URL, headers: { "Content-Type": "application/json" } }, env);
const KEYS = ["PRIMARYKEY-0123456789", "SECRETPATHTOKEN1234567890", "FALLBACKTWOKEY12345", "primary-rpc.test", "fallback-one.test", "fallback-two.test"];

const ok = (json: unknown, status = 200) => ({ status, json: async () => json }) as Response;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  __setSharedUpstreamPoolForTest(null);
});

describe("reading answers and transactions", () => {
  const sigBytes = Uint8Array.from({ length: 64 }, (_, i) => i + 1);
  const tx = (count: number, len = 65) => {
    const b = new Uint8Array(len);
    b[0] = count;
    b.set(sigBytes.subarray(0, Math.min(64, len - 1)), 1);
    return b;
  };
  it("an empty or odd answer from a node is not taken for a used-up quota", () => {
    expect(isQuotaBody(null)).toBe(false);
    expect(isQuotaBody("x")).toBe(false);
    expect(isQuotaBody(undefined)).toBe(false);
  });

  it("a broken send request yields no made-up transaction signature", () => {
    expect(sendTransactionSignature({})).toBeNull();
    expect(sendTransactionSignature({ params: [123] })).toBeNull();
    expect(sendTransactionSignature({ params: [bs58.encode(tx(0))] })).toBeNull();
    expect(sendTransactionSignature({ params: [bs58.encode(tx(200))] })).toBeNull();
    expect(sendTransactionSignature({ params: [bs58.encode(tx(1, 10))] })).toBeNull();
    expect(sendTransactionSignature({ params: ["0OIl-not-base58"] })).toBeNull();
    expect(sendTransactionSignature({ params: [""] })).toBeNull(); // empty: no count byte
    expect(sendTransactionSignature(null)).toBeNull(); // throws inside, caught
  });
});

describe("cancelling a request", () => {
  it("a request the caller cancels is also cancelled at the node", async () => {
    const seen: (AbortSignal | null | undefined)[] = [];
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      seen.push(init.signal);
      return { json: async () => ({ result: 5 }) } as unknown as Response;
    }) as unknown as typeof fetch;
    const ac = new AbortController();
    const r = await new UpstreamPool({ fetchImpl }).postRaw(mk(), REQ, "devnet", { signal: ac.signal });
    expect(r.status).toBe(200);
    expect(seen[0]).toBeDefined();
    expect(seen[0]!.aborted).toBe(false);
    ac.abort();
    expect(seen[0]!.aborted).toBe(true);
  });
});

describe("sends", () => {
  const SEND = { jsonrpc: "2.0", method: "sendTransaction", params: [Buffer.from(Uint8Array.from([1, ...Array.from({ length: 64 }, (_, i) => i + 1)])).toString("base64"), { encoding: "base64" }] };
  const DUP = { error: { code: -32002, message: "This transaction has already been processed" } };
  const net = (statusReply: () => Response) => {
    const fetchImpl = (async (url: string, init: RequestInit) => {
      const m = (JSON.parse(String(init.body)) as { method: string }).method;
      if (m === "getGenesisHash") return ok({ result: G });
      if (url === PRIMARY_URL) return { status: 429, json: async () => ({}) } as Response;
      return m === "getSignatureStatuses" ? statusReply() : ok(DUP);
    }) as unknown as typeof fetch;
    return fetchImpl;
  };

  it("a re-sent transaction is not reported as sent when it cannot be looked up", async () => {
    const pool = new UpstreamPool({ fetchImpl: net(() => ({ status: 503, json: async () => ({}) }) as Response) });
    const r = (await pool.post(mk(), SEND, "devnet")) as { error?: { code: number } };
    expect(r.error?.code).toBe(-32002); // passed through unchanged, never turned into a success
  });

  it("a re-sent transaction without a request id still gets a well-formed answer", async () => {
    const r = (await new UpstreamPool({ fetchImpl: net(() => ok({ result: { value: [{ err: null }] } })) }).post(mk(), SEND, "devnet")) as { id: unknown; result: string };
    expect(r.id).toBeNull();
    expect(r.result).toBe(bs58.encode(Uint8Array.from({ length: 64 }, (_, i) => i + 1)));
  });

  it("one unexplained failure of a send does not bench the main node; a second one does", async () => {
    // res.status of a null answer throws a plain TypeError: nobody knows whether the transaction arrived
    const fetchImpl = (async () => null as unknown as Response) as unknown as typeof fetch;
    const pool = new UpstreamPool({ fetchImpl });
    const primary = mk().slice(0, 1);
    await expect(pool.post(primary, SEND, "devnet")).rejects.toBeInstanceOf(UpstreamUnavailableError);
    expect(pool.isCooling(primary[0]!)).toBe(false);
    await expect(pool.post(primary, SEND, "devnet")).rejects.toBeInstanceOf(UpstreamUnavailableError);
    expect(pool.isCooling(primary[0]!)).toBe(true);
  });
});

describe("keys stay out of answers and logs", () => {
  it("a node password, user name or key does not show up in an error text", () => {
    const ups: UpstreamSpec[] = [{ id: "a", url: "https://user1234:pass5678@creds.test/abcdefghijkl?k=queryvalue99", headers: {}, primary: true }, { id: "b", url: "not a url", headers: {}, primary: false }];
    const s = secretsOf(ups);
    expect(s).toEqual(expect.arrayContaining(["pass5678", "user1234", "abcdefghijkl", "queryvalue99", "creds.test"]));
    expect(s).toContain("not a url");
    const text = redactText("failed https://user1234:pass5678@creds.test/abcdefghijkl?k=queryvalue99 token=abc123", ups);
    for (const x of ["pass5678", "user1234", "queryvalue99", "abc123", "creds.test"]) expect(text).not.toContain(x);
  });

  it("an answer that mentions a node address is scrubbed, and other answers reach the browser unchanged", () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(redactJson(circular, mk())).toBe(circular);
    const clean = { a: 1 };
    expect(redactJson(clean, mk())).toBe(clean);
    expect(redactJson(undefined, mk())).toBeUndefined();
    const dirty = redactJson({ msg: `see ${FB2} and ${PRIMARY_URL}` }, mk());
    for (const k of KEYS) expect(JSON.stringify(dirty)).not.toContain(k);
  });

  it("any thrown value becomes a short log line without keys", () => {
    expect(safeErrorText("plain")).toBe("plain");
    expect(safeErrorText({ toString: () => `boom ${PRIMARY_URL}` }, mk())).not.toContain("PRIMARYKEY");
    expect(safeErrorText(new Error("x".repeat(500)))).toHaveLength(200);
  });
});
