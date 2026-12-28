/**
 * Stands in for `@solana-mobile/wallet-adapter-mobile` in the browser build (next.config.ts aliases that name to this file).
 * The library that connects wallet apps by an Android intent weighs about 50 KB on the wire, and @solana/wallet-adapter-react imports it for everybody. Only Android Chrome can use it:
 * `getEnvironment` there never says MOBILE_WEB without "android" in the browser's name, and only then is one of the four below called.
 * So: on Android the real package is loaded before the wallet provider mounts (`androidWallet`, awaited in WalletProvider), and the four hand over to it unchanged. Elsewhere it is not loaded.
 */
type Real = {
  SolanaMobileWalletAdapter: new (config: unknown) => object;
  createDefaultAddressSelector: () => unknown;
  createDefaultAuthorizationResultCache: () => unknown;
  createDefaultWalletNotFoundHandler: () => unknown;
};
let real: Real | null = null;
const loaded = (): Real => { if (!real) throw new Error("The Android wallet code is not loaded"); return real; };

export const isAndroid = (userAgent: string): boolean => /android/i.test(userAgent);

/** resolves at once on every other system */
export async function androidWallet(userAgent = globalThis.navigator?.userAgent ?? ""): Promise<void> {
  if (!real && isAndroid(userAgent)) real = (await import("android-wallet-package")) as unknown as Real;
}

/** the library's own constant: wallet-adapter-react compares and stores it (a test holds the two equal) */
export const SolanaMobileWalletAdapterWalletName = "Mobile Wallet Adapter";
// a function that returns an object, called with `new`, gives that object: the real adapter itself, not a wrapper around it
export const SolanaMobileWalletAdapter = function (config: unknown) { return new (loaded().SolanaMobileWalletAdapter)(config); } as unknown as new (config: unknown) => object;
export const createDefaultAddressSelector = () => loaded().createDefaultAddressSelector();
export const createDefaultAuthorizationResultCache = () => loaded().createDefaultAuthorizationResultCache();
export const createDefaultWalletNotFoundHandler = () => loaded().createDefaultWalletNotFoundHandler();
