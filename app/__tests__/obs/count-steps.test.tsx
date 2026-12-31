// @vitest-environment happy-dom
/** Where visitors stop (lib/obs/steps.ts): what one count carries, what is marked as ours, and that the app counts at each place. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";

const w = vi.hoisted(() => ({ key: null as { toBase58: () => string } | null }));
vi.mock("@/hooks/useWalletCompat", () => ({ useWalletCompat: () => ({ publicKey: w.key, connected: !!w.key }) }));
vi.mock("@/hooks/lean/useLeanEngine", () => ({ useLeanAdapter: () => ({ adapter: null, info: null, error: null, connection: {} }), useLeanData: () => ({ refresh: async () => {} }) }));
vi.mock("@/hooks/lean/addons/useAddons", () => ({ useAddons: () => ({ ctx: null, caps: null, error: null, loaded: true }) }));
vi.mock("@/hooks/lean/addons/useMarketLimits", () => ({ useMarketLimits: () => ({ busy: null, items: [] }) }));
vi.mock("@solana/wallet-adapter-react", () => ({ useWallet: () => ({ wallets: [], wallet: null, select() {}, connect: async () => {}, disconnect: async () => {}, connected: false, publicKey: null, connecting: false }) }));
vi.mock("@/hooks/useWalletAdapterAvailable", () => ({ useWalletAdapterAvailable: () => true }));
vi.mock("@/hooks/useToast", () => ({ useToast: () => ({ toast() {} }) }));

import { COUNT_PATH, countStep, resetSteps, STEPS } from "@/lib/obs/steps";
import { useLeanFaucet } from "@/hooks/lean/useLeanFaucet";
import { LeanAppProvider } from "@/components/lean/app/LeanAppProvider";
import { ConnectButton } from "@/components/wallet/ConnectButton";

type Sent = { step: string; ours: boolean };
let sent: Sent[] = [], calls: Array<[string, RequestInit]> = [], answer = () => new Response(null, { status: 204 });
const driven = (v: boolean) => Object.defineProperty(navigator, "webdriver", { value: v, configurable: true });
const agent = (v: string) => Object.defineProperty(navigator, "userAgent", { value: v, configurable: true });
const PERSON = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36";
const names = () => sent.map((s) => s.step);
const newTab = () => { sessionStorage.clear(); resetSteps(); };

beforeEach(() => {
  sent = []; calls = []; w.key = null; answer = () => new Response(null, { status: 204 });
  localStorage.clear(); newTab(); window.history.replaceState(null, "", "/"); driven(false); agent(PERSON);
  vi.stubEnv("NEXT_PUBLIC_LEAN_ERROR_FALLBACK", "1"); vi.stubEnv("NEXT_PUBLIC_LEAN_CLUSTER", "devnet"); vi.stubEnv("NEXT_PUBLIC_DEFAULT_NETWORK", "devnet");
  vi.stubGlobal("fetch", vi.fn(async (url: RequestInfo | URL, init: RequestInit) => { calls.push([String(url), init]); if (String(url) === COUNT_PATH) sent.push(JSON.parse(String(init.body)) as Sent); return answer(); }));
});
afterEach(() => { cleanup(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); delete (window as { __percObs?: unknown }).__percObs; });

describe("one count", () => {
  it("is the step's name and whether it is ours, with no cookie and nothing of the page but the site", () => {
    countStep("page");
    expect(calls).toHaveLength(1);
    const [url, init] = calls[0]!;
    expect(url).toBe(COUNT_PATH);
    expect(JSON.parse(String(init.body))).toEqual({ step: "page", ours: false });
    expect(init.headers).toEqual({ "content-type": "application/json" });
    expect(init.credentials).toBe("omit"); expect(init.referrerPolicy).toBe("origin"); expect(init.keepalive).toBe(true);
  });
  it("is made once per tab for each step, also after a reload; a new tab counts again", () => {
    countStep("page"); countStep("page"); resetSteps(); countStep("page"); // resetSteps without a new sessionStorage = a reload
    expect(names()).toEqual(["page"]);
    countStep("wallet_asked"); newTab(); countStep("page");
    expect(names()).toEqual(["page", "wallet_asked", "page"]);
  });
  it("is made once per page where storage is off, and nothing throws", () => {
    const off = () => { throw new Error("SecurityError"); };
    vi.stubGlobal("sessionStorage", { getItem: off, setItem: off, removeItem: off, clear() {} }); vi.stubGlobal("localStorage", { getItem: off, setItem: off, removeItem: off, clear() {} });
    expect(() => { countStep("page"); countStep("page"); }).not.toThrow();
    expect(names()).toEqual(["page"]);
  });
  it("is not made where error reports are off", () => {
    vi.stubEnv("NEXT_PUBLIC_LEAN_ERROR_FALLBACK", "");
    countStep("page");
    expect(calls).toHaveLength(0);
  });
  it("a count that fails is not tried again and nothing throws", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    expect(() => countStep("page")).not.toThrow(); expect(() => countStep("page")).not.toThrow();
    await act(async () => {});
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("what is ours is marked, not dropped", () => {
  const one = () => { newTab(); sent = []; countStep("page"); return sent[0]!.ours; };
  it("a driven browser", () => { driven(true); expect(one()).toBe(true); });
  it.each(["Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)", "Mozilla/5.0 HeadlessChrome/140.0", "Chrome-Lighthouse", "Mozilla/5.0 (compatible; YandexBot/3.0)", "Pingdom.com_bot_version_1.4"])("a robot: %s", (ua) => { agent(ua); expect(one()).toBe(true); });
  it.each([PERSON, "Mozilla/5.0 (Linux; Android 12; CUBOT KINGKONG) Chrome/140.0 Mobile Safari/537.36", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Phantom/ios"])("not a person: %s", (ua) => { agent(ua); expect(one()).toBe(false); });
  it("a browser that once opened the app with ?ours=1, until ?ours=0", () => {
    window.history.replaceState(null, "", "/?ours=1"); expect(one()).toBe(true);
    window.history.replaceState(null, "", "/trade"); resetSteps(); expect(one()).toBe(true);
    window.history.replaceState(null, "", "/?ours=0"); expect(one()).toBe(false);
    window.history.replaceState(null, "", "/"); expect(one()).toBe(false);
  });
});

describe("with the error reporter watching every request", () => {
  it("a count carries no visit id, and a count that is refused is not reported", async () => {
    const { installReporter } = await import("@/lib/obs/report/client");
    installReporter();
    answer = () => new Response("{}", { status: 404 });
    countStep("page");
    await act(async () => { await new Promise((r) => setTimeout(r, 1_100)); }); // past the reporter's first send
    expect(calls.filter(([u]) => u === COUNT_PATH)).toHaveLength(1);
    expect(calls[0]![1].headers).toEqual({ "content-type": "application/json" });
    expect(calls.filter(([u]) => u !== COUNT_PATH)).toEqual([]);
  });
});

describe("where the app counts", () => {
  it("page: when the app starts in a browser", async () => {
    vi.resetModules();
    await import("@/instrumentation-client");
    expect(names()).toEqual(["page"]);
  });
  it("wallet asked: the press on Connect wallet", () => {
    render(<ConnectButton />);
    expect(names()).toEqual([]);
    fireEvent.click(screen.getByTestId("wallet-connect"));
    expect(names()).toEqual(["wallet_asked"]);
  });
  it("wallet connected: when the app first has an address, and not before", () => {
    const ui = () => <LeanAppProvider><i /></LeanAppProvider>, r = render(ui());
    expect(names()).toEqual([]);
    w.key = { toBase58: () => "A" }; r.rerender(ui());
    w.key = { toBase58: () => "B" }; r.rerender(ui());
    expect(names()).toEqual(["wallet_connected"]);
  });
  const faucet = async (ok: boolean, wallet: string | null = "Wallet111") => {
    const fetcher = vi.fn(async (_u: RequestInfo | URL, init?: RequestInit) => new Response(JSON.stringify(init?.method === "POST" ? (ok ? { solLamports: "1" } : { error: "limit" }) : { enabled: true }), { status: init?.method === "POST" && !ok ? 429 : 200 }));
    const r = renderHook(() => useLeanFaucet(wallet, "Mint111", fetcher as unknown as typeof fetch));
    await act(async () => { await r.result.current.claim(); });
  };
  it("faucet pressed and faucet given", async () => { await faucet(true); expect(names()).toEqual(["faucet_pressed", "faucet_given"]); });
  it("faucet pressed and refused: not given", async () => { await faucet(false); expect(names()).toEqual(["faucet_pressed"]); });
  it("no wallet, nothing asked of the faucet: not pressed", async () => { await faucet(true, null); expect(names()).toEqual([]); });
  it("every step has a name the server takes", () => { expect(new Set(STEPS).size).toBe(STEPS.length); });
});
