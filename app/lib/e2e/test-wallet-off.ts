/** Stand-in for lib/e2e/test-wallet.ts in every build without the test-wallet flag (next.config.ts aliases the import here). */
export const createE2ETestWallet = (): never => { throw new Error("test wallet not available in this build"); };
