import path from 'node:path';
import { defineConfig } from 'vitest/config';

// Unit tests for pure logic (no browser): `yarn test`. Browser flows are covered
// by Playwright in e2e/ (`yarn test:e2e`).
export default defineConfig({
  resolve: { alias: { '@': path.resolve(__dirname, 'src') } },
  test: {
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    environment: 'node',
  },
});
