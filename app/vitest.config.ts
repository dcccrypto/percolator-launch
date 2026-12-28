import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';
import { existsSync, realpathSync } from 'fs';

// as in next.config.ts: a dependency of wallet-adapter-react, under it (npm may nest it there) or beside it
const walletReact = realpathSync(path.join(__dirname, 'node_modules/@solana/wallet-adapter-react'));
const androidWallet = ['node_modules', '../..'].map((d) => path.join(walletReact, d, '@solana-mobile/wallet-adapter-mobile/lib/esm/index.browser.js')).find((p) => existsSync(p)) ?? '';

export default defineConfig({
  plugins: [react()],
  define: {
    'process.env.NODE_ENV': JSON.stringify('development'),
  },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: ['./__tests__/setup.ts'],
    env: {
      NODE_ENV: 'development',
      // Test environment is always devnet; prevents getConfig() mainnet validation errors
      // when NEXT_PUBLIC_DEFAULT_NETWORK is not set in the test process env.
      NEXT_PUBLIC_DEFAULT_NETWORK: 'devnet',
      // Valid program ID for tests (module-level consts evaluated at load time need a real pubkey)
      NEXT_PUBLIC_PROGRAM_ID: '5BZWY6XWPxuWFxs2nPCLLsVaKRWZVnzZh3FkJDLJBkJf',
      // lib/market-registry.ts memoizes the market rows per instance; tests read fresh rows each
      // call unless they opt in (see __tests__/lib/market-registry-memo.test.ts).
      MARKET_ROWS_MEMO_MS: '0',
      REGISTERED_MARKETS_DB_MEMO_MS: '0',
    },
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json', 'html', 'lcov'],
      include: [
        'app/**/*.{ts,tsx}',
        'components/**/*.{ts,tsx}',
        'hooks/**/*.{ts,tsx}',
        'lib/**/*.{ts,tsx}',
      ],
      exclude: [
        '**/*.test.{ts,tsx}',
        '**/*.spec.{ts,tsx}',
        'app/layout.tsx',
        'app/providers.tsx',
        '__tests__/**',
        '.next/**',
      ],
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 80,
        statements: 80,
      },
    },
    testTimeout: 10000,
    retry: process.env.CI ? 3 : 0,
    include: ['__tests__/**/*.test.{ts,tsx}', '__tests__/**/*.spec.{ts,tsx}'],
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './'),
      'android-wallet-package': androidWallet,
    },
  },
});
