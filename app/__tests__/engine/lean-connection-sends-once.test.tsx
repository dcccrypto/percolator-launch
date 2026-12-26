// @vitest-environment happy-dom
/** A build with its own RPC url (NEXT_PUBLIC_LEAN_RPC_URL): the connection posts a send once, because lib/tx.ts has the re-send rule; reads still ride out a rate limit. */
import { afterEach, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
vi.mock("@/hooks/useWalletCompat", () => { const c = { connection: {} }; return { useWalletCompat: () => ({ publicKey: null }), useConnectionCompat: () => c }; });
import { useLeanConnection } from "@/hooks/lean/useLeanEngine";

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it("one post per send, reads are retried", async () => {
  const posts: string[] = [];
  vi.stubEnv("NEXT_PUBLIC_LEAN_RPC_URL", "http://rpc.test");
  vi.stubGlobal("fetch", async (_u: unknown, init: { body: string }) => {
    const { method, id } = JSON.parse(init.body) as { method: string; id: string };
    posts.push(method);
    if (method === "sendTransaction" || posts.length < 4) return new Response("rate limited", { status: 429, statusText: "Too Many Requests" });
    return new Response(JSON.stringify({ jsonrpc: "2.0", id, result: 7 }), { status: 200 });
  });
  const c = renderHook(() => useLeanConnection()).result.current;
  await expect(c.sendRawTransaction(Buffer.from([1]))).rejects.toThrow(/^429/);
  expect(posts).toEqual(["sendTransaction"]);
  expect(await c.getBlockHeight()).toBe(7);
}, 20_000);
