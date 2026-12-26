// @vitest-environment node
// The sibling of aw2-app-crowd-1225-18: a chain that does not answer is "try again", not "not available on this deployment"; and the pages that ask share one question.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";
import { Keypair } from "@solana/web3.js";
import { DEVNET_GENESIS_HASH } from "@/lib/server-sol-faucet";

const h = vi.hoisted(() => ({ conn: {} as Record<string, unknown> }));
vi.mock("@/lib/server-rpc", () => ({ getServerConnection: () => h.conn, sendAndConfirmServerTx: async () => "sig" }));
vi.mock("@/lib/feeds/list-json", () => ({ feedListJson: async () => ({ feeds: [] }) }));
vi.mock("@/lib/feeds/tokens", () => ({ searchTokens: async () => [] }));

import { GET as FEEDS } from "@/app/api/lean/feeds/route";
import { GET as TOKENS } from "@/app/api/lean/tokens/route";

const k = () => Keypair.generate().publicKey.toBase58();
const list = () => FEEDS(new NextRequest("http://app.test/api/lean/feeds"));
const search = () => TOKENS(new NextRequest("http://app.test/api/lean/tokens?q=abc"));

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_LEAN_CLUSTER", "devnet");
  vi.stubEnv("LEAN_FEED_ADMIN_KEYPAIR", JSON.stringify([...Keypair.generate().secretKey]));
  vi.stubEnv("LEAN_PUSHFEED_PROGRAM", k());
  vi.stubEnv("LEAN_PUSHFEED_SET", k());
});
afterEach(() => vi.unstubAllEnvs());

describe("crowd-18, the feed routes", () => {
  it("no answer from the chain is said as such, and is not remembered", async () => {
    let up = false, asked = 0;
    h.conn = { rpcEndpoint: "https://one.test", getGenesisHash: async () => { asked++; if (!up) throw new Error("503"); return DEVNET_GENESIS_HASH; } };
    for (const r of [await list(), await search()]) expect([r.status, (await r.json()).error]).toEqual([503, "The network did not answer. Try again shortly."]);
    up = true; asked = 0;
    for (const r of await Promise.all([list(), list(), search(), search()])) expect(r.status).toBe(200);
    expect(asked).toBe(1);
  });
});
