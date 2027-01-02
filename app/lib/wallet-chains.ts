/**
 * Which network a browser wallet is on, as far as it can be known. The Wallet Standard has no field for it: a wallet lists the networks its account CAN be used for, and Phantom and Backpack list
 * all of them wherever they stand. So "your wallet is on Mainnet" can be said only of a wallet whose account is not for devnet; every other one is told what to look at, before it signs.
 */
const NAMES: Record<string, string> = { "solana:mainnet": "Mainnet", "solana:devnet": "Devnet", "solana:testnet": "Testnet", "solana:localnet": "a local network" };
const nameOf = (chain: string): string => NAMES[chain] ?? "another network";

/** the networks the account in use is for, as the wallet lists them ("solana:mainnet"); null: it lists none */
export function chainsOf(adapter: unknown, address: string | undefined): readonly string[] | null {
  const w = (adapter as { wallet?: { accounts?: readonly { address?: string; chains?: readonly string[] }[] } } | null | undefined)?.wallet;
  const chains = w?.accounts?.find((a) => a.address === address)?.chains?.filter((c) => c.startsWith("solana:"));
  return chains?.length ? chains : null;
}

/** known: the account is not for the network of this site ("mainnet" | "devnet"). null: it is, or nobody can tell */
export function wrongNetwork(chains: readonly string[] | null, net: string): string | null {
  const ours = `solana:${net}`;
  if (!chains || chains.includes(ours)) return null;
  return `Your wallet is on ${nameOf(chains.includes("solana:mainnet") ? "solana:mainnet" : chains[0]!)}. This site runs on ${nameOf(ours)}${net === "devnet" ? ", with test money" : ""}. Switch the wallet to ${nameOf(ours)} in its settings and connect again, or use another wallet with the same account.`;
}
/** not known: the account is for devnet and for Mainnet, and the wallet does not say which it stands on */
export const mayBeOnMainnet = (chains: readonly string[] | null, net: string): boolean => net === "devnet" && !!chains?.includes("solana:devnet") && chains.includes("solana:mainnet");
export const MAY_BE_ON_MAINNET = "This site runs on Devnet, with test money. If your wallet is on Mainnet, switch it to Devnet before you sign.";

/** who has read that line and put it away: by wallet address, in this browser */
const KEY = "lean.wallet-network-read", MOST = 20;
const read = (): string[] => { try { const v: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]"); return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []; } catch { return []; } };
export const hasReadNetwork = (address: string): boolean => read().includes(address);
export function setReadNetwork(address: string): void { try { localStorage.setItem(KEY, JSON.stringify([address, ...read().filter((a) => a !== address)].slice(0, MOST))); } catch { /* it is said again next time */ } }
