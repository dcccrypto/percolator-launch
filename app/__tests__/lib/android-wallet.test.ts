/** The wallet library for Android intents is loaded on Android only (lib/wallet/android-wallet.ts), and there it is the real one. */
import { readFileSync, readdirSync, realpathSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
// @ts-expect-error the package's own file, no types under this name
import * as real from "android-wallet-package";

const PIXEL = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36", IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1";
const fresh = async () => { vi.resetModules(); return import("@/lib/wallet/android-wallet"); };
const config = () => ({ addressSelector: real.createDefaultAddressSelector(), appIdentity: { uri: "https://example.com" }, authorizationResultCache: real.createDefaultAuthorizationResultCache(), cluster: "devnet", onWalletNotFound: real.createDefaultWalletNotFoundHandler() });

describe("Android wallet code", () => {
  beforeEach(() => vi.resetModules());

  it("has the library's own name for the adapter: it is compared and stored", async () => {
    expect((await fresh()).SolanaMobileWalletAdapterWalletName).toBe(real.SolanaMobileWalletAdapterWalletName);
  });

  it("is not loaded on another system", async () => {
    const m = await fresh();
    await m.androidWallet(IPHONE);
    expect(() => m.createDefaultAddressSelector()).toThrow(/not loaded/);
  });

  it("gives the real adapter on Android, not a wrapper", async () => {
    const m = await fresh();
    await m.androidWallet(PIXEL);
    const { SolanaMobileWalletAdapter: Real } = await import("android-wallet-package" as string);
    const a = new m.SolanaMobileWalletAdapter(config());
    expect(a).toBeInstanceOf(Real);
    expect(a.constructor).toBe(Real);
    expect((a as { name: string }).name).toBe(m.SolanaMobileWalletAdapterWalletName);
    expect(typeof (m.createDefaultAddressSelector() as { select: unknown }).select).toBe("function");
  });

  it("has every name that wallet-adapter-react takes from the package, so an update of that library cannot miss one", async () => {
    const m = await fresh(), dir = path.join(realpathSync("node_modules/@solana/wallet-adapter-react"), "lib/esm");
    const names = readdirSync(dir).filter((f) => f.endsWith(".js")).flatMap((f) => [...readFileSync(path.join(dir, f), "utf8").matchAll(/import \{([^}]*)\} from '@solana-mobile\/wallet-adapter-mobile'/g)].flatMap((x) => x[1]!.split(",").map((n) => n.trim()).filter(Boolean)));
    expect(names.length).toBeGreaterThan(4);
    for (const n of names) expect(m, n).toHaveProperty(n);
  });

  it("asks for the package only where the library itself could use it: its rule needs 'android' in the browser's name", async () => {
    const src = readFileSync(path.join(realpathSync("node_modules/@solana/wallet-adapter-react"), "lib/esm/getEnvironment.js"), "utf8");
    expect(src).toContain("/android/i.test(userAgentString)");
    expect((await fresh()).isAndroid(PIXEL)).toBe(true);
  });
});
