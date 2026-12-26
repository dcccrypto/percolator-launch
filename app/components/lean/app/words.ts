/** Short forms of addresses and their pages in the explorer. */
export const shortKey = (k: string | { toBase58(): string }, n = 4): string => { const s = typeof k === "string" ? k : k.toBase58(); return `${s.slice(0, n)}…${s.slice(-n)}`; };
export const explorerTx = (sig: string): string => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
export const explorerAddr = (a: string): string => `https://explorer.solana.com/address/${a}?cluster=devnet`;
