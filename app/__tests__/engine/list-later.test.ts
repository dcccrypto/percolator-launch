// @vitest-environment happy-dom
/** app-list-0102: where the first picture draws nothing from the market list (a visitor's /portfolio and /create), the <head> script leaves its request to the app's first ask */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { __resetSnapshotForTest, armSnapshot, bootFile, bootFileAnyAge, bootScript, requestFile, snapshotUsable } from "@/lib/engine/snapshot";

const listAsks = (f: ReturnType<typeof vi.fn>) => f.mock.calls.map((c) => String(c[0])).filter((u) => /^\/api\/lean\/snapshot(\?page=\w+)?$/.test(u));
/** the <head> script, run as the page runs it; `age` = how old the file's reads are when it is answered */
function load(path: string, answer: () => Promise<Response> = async () => Response.json({ v: 1, at: Date.now(), entries: {} })) {
  window.history.pushState({}, "", path);
  const fetch = vi.fn((_url: string, _init?: RequestInit) => answer());
  vi.stubGlobal("fetch", fetch);
  new Function(bootScript(undefined))();
  return fetch;
}
const settle = () => new Promise((r) => setTimeout(r, 20));
beforeEach(() => { window.localStorage.clear(); document.documentElement.removeAttribute("data-no-wallet"); vi.stubEnv("NEXT_PUBLIC_PRIVY_APP_ID", ""); });
afterEach(() => { __resetSnapshotForTest(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); delete (window as unknown as Record<string, unknown>).__LEAN_BOOT__; window.history.pushState({}, "", "/"); });

describe("a visitor on a page whose first picture needs no market list", () => {
  for (const [path, url] of [["/portfolio", "/api/lean/snapshot"], ["/create", "/api/lean/snapshot?page=create"], ["/create/", "/api/lean/snapshot?page=create"]] as const) {
    it(`${path}: not asked for by the <head> script, asked for once when the app takes it up`, async () => {
      const fetch = load(path);
      await settle();
      expect(listAsks(fetch)).toEqual([]);
      armSnapshot(() => 0);
      const [a, b] = await Promise.all([bootFile(), bootFileAnyAge()]);
      expect(listAsks(fetch)).toEqual([url]);
      expect(a).not.toBeNull();
      expect(b).not.toBeNull();
      await settle();
      expect(snapshotUsable()).toBe(true);
    });
  }
  it("the app's connection asks by itself, and its first reads are answered from the file", async () => {
    const fetch = load("/portfolio");
    armSnapshot(() => 0);
    expect(listAsks(fetch)).toHaveLength(1);
    await settle();
    expect(snapshotUsable()).toBe(true);
  });
  it("a second ask for the file while it is on its way (the list's 2 s retry) gets that one, not a second copy", async () => {
    let answer!: (r: Response) => void;
    const fetch = load("/portfolio", () => new Promise<Response>((r) => { answer = r; }));
    armSnapshot(() => 0);
    const again = requestFile("/api/lean/snapshot");
    expect(listAsks(fetch)).toHaveLength(1);
    answer(Response.json({ v: 1, at: Date.now(), entries: {} }));
    expect(await again).not.toBeNull();
  });
  it("after a request that failed, the next ask goes to the server again", async () => {
    let fails = true;
    const fetch = load("/portfolio", async () => { if (fails) throw new Error("offline"); return Response.json({ v: 1, at: Date.now(), entries: {} }); });
    armSnapshot(() => 0);
    await settle();
    fails = false;
    expect(await requestFile("/api/lean/snapshot")).not.toBeNull();
    expect(listAsks(fetch)).toHaveLength(2);
  });
  it("whoever reads the file first asks for it", async () => {
    for (const read of [bootFile, bootFileAnyAge]) {
      delete (window as unknown as Record<string, unknown>).__LEAN_BOOT__;
      const fetch = load("/portfolio");
      expect(await read()).not.toBeNull();
      expect(listAsks(fetch)).toHaveLength(1);
    }
  });
  it("the file's age is still counted from its reads: one a minute old answers nothing", async () => {
    load("/portfolio", async () => Response.json({ v: 1, at: Date.now() - 60_000, entries: {} }));
    armSnapshot(() => 0);
    expect(await bootFile()).toBeNull();
    expect(snapshotUsable()).toBe(false);
  });
  it("a request that fails leaves no file, and is not asked again by the next reader", async () => {
    const fetch = load("/portfolio", async () => { throw new Error("offline"); });
    expect(await bootFile()).toBeNull();
    expect(await bootFile()).toBeNull();
    expect(listAsks(fetch)).toHaveLength(1);
  });
});

describe("asked for by the <head> script, as before", () => {
  for (const path of ["/", "/markets", "/stake", "/trade", "/trade/54Zepkt7yby91JVB6kyyPswpvjt8FFQaEfpmfhwvHHqC", "/faucet", "/portfolio-help", "/create/other"]) {
    it(path, () => {
      expect(listAsks(load(path))).toHaveLength(1);
    });
  }
  it("and there the list's retry still makes its own request beside a file that is slow to come", () => {
    const fetch = load("/markets", () => new Promise<Response>(() => {}));
    armSnapshot(() => 0);
    void requestFile("/api/lean/snapshot");
    expect(listAsks(fetch)).toHaveLength(2);
  });
  it("a browser that remembers a wallet: a connected wallet's page waits for nothing", () => {
    window.localStorage.setItem("walletName", '"Phantom"');
    for (const path of ["/portfolio", "/create"]) {
      expect(listAsks(load(path))).toHaveLength(1);
    }
  });
  it("a build that signs in with Privy, which keeps its own record", () => {
    vi.stubEnv("NEXT_PUBLIC_PRIVY_APP_ID", "x");
    expect(listAsks(load("/portfolio"))).toHaveLength(1);
  });
});
