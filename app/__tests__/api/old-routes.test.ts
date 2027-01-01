/**
 * Routes of the earlier devnet app: not offered by this branch's sites any more (lib/old-routes.ts).
 * Market registration and keeper enrolment stay on the mainnet build.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.unmock("@/lib/old-routes");

const TEST_MONEY = [
  "airdrop",
  "auto-fund",
  "devnet-airdrop",
  "devnet-mint-token",
  "devnet-mirror-mint",
  "devnet-pre-fund",
  "devnet-register-mint",
  "faucet",
];
const REGISTRATION = ["markets", "oracle-keeper/register"];

const routes = import.meta.glob<{ POST: (r: NextRequest) => Promise<Response> }>("../../app/api/**/route.ts");

async function post(route: string, network: string) {
  vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", network);
  vi.resetModules();
  const { POST } = await routes[`../../app/api/${route}/route.ts`]!();
  return POST(new NextRequest(`https://percolator.trade/api/${route}`, { method: "POST", body: "not json" }));
}

const MOVED = { error: "Not offered here. Devnet is at devnet.percolator.trade." };

afterEach(() => vi.unstubAllEnvs());

describe("routes of the earlier devnet app", () => {
  it.each(TEST_MONEY.flatMap((r) => [[r, "devnet"], [r, "mainnet"]]))("%s is not offered (%s build)", async (route, network) => {
    const res = await post(route, network);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual(MOVED);
  });

  it.each(REGISTRATION)("%s is not offered on the devnet build", async (route) => {
    const res = await post(route, "devnet");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual(MOVED);
  });

  it.each(REGISTRATION)("%s still answers for itself on the mainnet build", async (route) => {
    const res = await post(route, "mainnet");
    expect(res.status).not.toBe(404);
    expect(await res.json()).not.toEqual(MOVED);
  });

  it("the list names every route that mints test tokens", async () => {
    const sources = import.meta.glob<string>("../../app/api/**/route.ts", { query: "?raw", import: "default" });
    const users: string[] = [];
    for (const [path, load] of Object.entries(sources)) {
      if (/(get|require)DevnetMintSigner\(|env\.DEVNET_MINT_AUTHORITY_KEYPAIR/.test(await load())) {
        users.push(path.slice("../../app/api/".length, -"/route.ts".length));
      }
    }
    expect(users.length).toBeGreaterThan(0);
    expect(TEST_MONEY).toEqual(expect.arrayContaining(users));
  });
});
