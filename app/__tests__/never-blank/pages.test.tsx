// @vitest-environment happy-dom
/**
 * never-blank-1225: a visitor never sees an empty market list, and is never shown a red box for a read that is only refused. The real provider, pages and list code; only the network is made
 * up. The market file is one that was recorded from the devnet test site (public data).
 */
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { resolve } from "node:path";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const env = vi.hoisted(() => ({ wallet: null as null | { toBase58(): string; equals(o: unknown): boolean; toBuffer(): Buffer; toBytes(): Uint8Array }, path: "/markets", market: undefined as string | undefined, connection: {} }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: env.wallet, connected: !!env.wallet }), useConnectionCompat: () => ({ connection: env.connection }) }));
vi.mock("next/navigation", () => ({ usePathname: () => env.path, useParams: () => ({ slab: env.market }), useRouter: () => ({ push: () => {}, replace: () => {} }), useSearchParams: () => new URLSearchParams() }));
vi.mock("@/components/wallet/ConnectButton", () => ({ ConnectButton: () => null }));

const DIR = resolve(__dirname, "../fixtures/never-blank");
const MANIFEST = readFileSync(`${DIR}/manifest.json`, "utf8");
const file = () => JSON.parse(gunzipSync(readFileSync(`${DIR}/page-file.json.gz`)).toString("utf8")) as { at: number; entries: Record<string, unknown>; heads: Record<string, { n: string }> };
/** a market of the file that trades */
const NAME = "Fartcoin";

type How = "ok" | "refused" | "empty" | "broken" | "slow";
const net = { snapshot: "refused" as How, rpc: "refused" as How, fileAgeMs: 0, asked: { snapshot: 0, rpc: 0 } };
const answer = (how: How, ok: () => Response): Promise<Response> =>
  how === "ok" ? Promise.resolve(ok()) : how === "refused" ? Promise.resolve(new Response('{"error":{"code":429,"message":"Too many requests"}}', { status: 429 }))
    : how === "empty" ? Promise.resolve(new Response("", { status: 200 })) : how === "broken" ? Promise.resolve(new Response("<html>502</html", { status: 200 })) : new Promise<Response>(() => {});
const fakeFetch = (input: RequestInfo | URL): Promise<Response> => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.includes("/api/lean/snapshot")) { net.asked.snapshot++; return answer(net.snapshot, () => Response.json({ ...file(), at: Date.now() - net.fileAgeMs }, { headers: { date: new Date().toUTCString() } })); }
  if (url.includes("rpc")) { net.asked.rpc++; return answer(net.rpc, () => Response.json({ jsonrpc: "2.0", id: 1, result: null })); }
  return Promise.resolve(new Response("", { status: 503 }));
};

/** what the <head> script leaves behind: null = its request for the file was refused */
const boot = (snap: unknown) => { (window as unknown as Record<string, unknown>).__LEAN_BOOT__ = { snap: Promise.resolve(snap) }; };
const keep = (ageMs: number) => window.localStorage.setItem("percolator.lean.lastList.v1", JSON.stringify({ v: 1, at: Date.now() - ageMs, snap: { ...file(), at: Date.now() - ageMs } }));
const wait = async (ms: number) => { for (let t = 0; t < ms; t += 100) await act(async () => { await new Promise((r) => setTimeout(r, 100)); }); };
const until = async (what: () => boolean, ms: number) => { for (let t = 0; t < ms && !what(); t += 100) await wait(100); return what(); };
const rows = () => screen.queryAllByTestId("lean-market-row");
const said = () => document.body.textContent ?? "";

async function page(which: "markets" | "trade" | "home" = "markets") {
  const { LeanAppProvider } = await import("@/components/lean/app/LeanAppProvider");
  const P = which === "markets" ? (await import("@/components/lean/app/pages/LeanMarkets")).default : which === "home" ? (await import("@/components/lean/app/pages/LeanHomeMarkets")).default : (await import("@/components/lean/app/pages/LeanTrade")).default;
  return render(<LeanAppProvider><P /></LeanAppProvider>);
}

beforeEach(async () => {
  vi.stubEnv("NEXT_PUBLIC_LEAN_DEPLOYMENT", MANIFEST); vi.stubEnv("NEXT_PUBLIC_PERCOLATOR_ENGINE", "lean"); vi.stubEnv("NEXT_PUBLIC_LEAN_CLUSTER", "devnet");
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  const { Connection } = await import("@solana/web3.js"), { rateLimitRetryFetch } = await import("@/lib/engine/rpc");
  env.connection = new Connection("http://127.0.0.1:1/api/rpc", { commitment: "confirmed", disableRetryOnRateLimit: true, fetch: rateLimitRetryFetch({ retries: 1, baseMs: 20 }) as never });
  const { __setEngineForTest } = await import("@/lib/engine/config"); __setEngineForTest("lean");
  Object.assign(net, { snapshot: "refused", rpc: "refused", fileAgeMs: 0, asked: { snapshot: 0, rpc: 0 } });
  env.wallet = null; env.path = "/markets"; env.market = undefined;
  window.localStorage.clear(); boot(null);
});
afterEach(async () => {
  cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
  (await import("@/lib/engine/first-look")).__resetLookForTest?.();
});

describe("the market list", () => {
  for (const how of ["refused", "empty", "broken", "slow"] as const) {
    it(`a list that was seen before stays when the list file and the RPC are both ${how}, with its age and no alarm`, async () => {
      net.snapshot = how; net.rpc = how; keep(5 * 60_000);
      await page();
      expect(await until(() => rows().length > 0, 6_000)).toBe(true);
      expect(said()).toContain(NAME);
      expect(await until(() => !!screen.queryByTestId("lean-updating"), 3_000)).toBe(true);
      expect(screen.getByTestId("lean-updating").textContent).toMatch(/^Updating\. Prices from 5 min ago\.$/);
      expect(screen.queryByRole("alert")).toBeNull();
    }, 20_000);
  }
  it("a list file that hangs does not keep the saved list off the screen", async () => {
    (window as unknown as Record<string, unknown>).__LEAN_BOOT__ = { snap: new Promise(() => {}) }; // the <head> script's request: never answered
    net.snapshot = "slow"; net.rpc = "refused"; keep(5 * 60_000);
    await page();
    expect(await until(() => rows().length > 0, 3_000)).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
  }, 20_000);
  it("a first visit with everything refused: one plain sentence, no red box, and the list is there within 3 s of the file answering", async () => {
    await page();
    await wait(1_500);
    expect(rows()).toHaveLength(0);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(said()).toContain("Still loading. Trying again every few seconds.");
    const before = net.asked.snapshot;
    net.snapshot = "ok";
    expect(await until(() => rows().length > 0, 3_500)).toBe(true);
    expect(net.asked.snapshot).toBeGreaterThan(before);
    expect(screen.queryByRole("alert")).toBeNull();
  }, 20_000);
  it("the server's old copy is shown with its age while the RPC is refused", async () => {
    net.snapshot = "ok"; net.fileAgeMs = 10 * 60_000;
    await page();
    expect(await until(() => rows().length > 0, 8_000)).toBe(true);
    expect(await until(() => !!screen.queryByTestId("lean-updating"), 3_000)).toBe(true);
    expect(screen.getByTestId("lean-updating").textContent).toMatch(/Prices from 10 min ago/);
    expect(screen.queryByRole("alert")).toBeNull();
  }, 20_000);
  it("the file is kept for the next load: what was on screen is there after a reload with everything refused", async () => {
    boot({ ...file(), at: Date.now() - 3_000 });
    const first = await page();
    expect(await until(() => rows().length > 0, 8_000)).toBe(true);
    await wait(500);
    first.unmount(); (await import("@/lib/engine/first-look")).__resetLookForTest?.();
    boot(null);
    await page();
    expect(await until(() => rows().length > 0, 6_000)).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
  }, 30_000);
});

describe("the trade page", () => {
  it("an old list shows the market with its age and no order ticket", async () => {
    keep(5 * 60_000); env.path = "/trade";
    env.market = Object.entries(file().heads).find(([, h]) => h.n.startsWith(NAME))![0];
    await page("trade");
    expect(await until(() => !!screen.queryByTestId("lean-look-market"), 8_000)).toBe(true);
    expect(said()).toContain(NAME);
    expect(await until(() => !!screen.queryByTestId("lean-updating"), 3_000)).toBe(true);
    // an old reading says no state, no funding and no open interest: nobody knows them now
    expect(screen.getByTestId("lean-look-market").textContent).toMatch(/Last known price/); expect(screen.getByTestId("lean-look-market").textContent).not.toMatch(/Trading|Funding|Open interest/); expect(screen.getByTestId("lean-look-no-orders").textContent).toMatch(/nothing can be opened or closed/);
    expect(screen.queryByTestId("lean-trade-side")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  }, 20_000);
  it("/trade while the RPC does not answer (no error yet) shows the recent list's market within a few seconds, without a ticket", async () => {
    keep(10_000); env.path = "/trade"; net.rpc = "slow";
    await page("trade");
    expect(await until(() => !!screen.queryByTestId("lean-look-market"), 5_000)).toBe(true);
    expect(await until(() => !!screen.queryByTestId("lean-updating"), 2_000)).toBe(true); // its age is said although it is recent
    expect(screen.queryByTestId("lean-trade-side")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  }, 20_000);
  it("/trade first visit while nothing answers: one plain sentence within a few seconds, not a blank frame", async () => {
    env.path = "/trade"; net.rpc = "slow"; net.snapshot = "slow";
    await page("trade");
    expect(await until(() => said().includes("Still loading. Trying again every few seconds."), 4_000)).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
  }, 20_000);
});

describe("the home page", () => {
  it("first visit while nothing answers: a sentence within a few seconds, not bars alone", async () => {
    net.rpc = "slow"; net.snapshot = "slow"; env.path = "/";
    await page("home");
    expect(await until(() => said().includes("Still loading. Trying again every few seconds."), 4_000)).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();
  }, 20_000);
});
