import { defineConfig } from 'vitest/config'
export default defineConfig({
  plugins: [
    {
      name: 'node-sqlite-test-external',
      enforce: 'pre',
      resolveId(id) {
        if (id === 'node:sqlite') return { id, external: true }
      },
    },
  ],
  test: {
    server: { deps: { external: ['node:sqlite'] } },
    include: [
      'packages/*/test/**/*.test.ts',
      'apps/*/test/**/*.test.{ts,tsx}',
      'tests/**/*.test.ts',
    ],
    testTimeout: 20_000,
    hookTimeout: 20_000,
    coverage: {
      provider: 'v8',
      include: [
        'packages/*/src/**/*.ts',
        'apps/*/src/**/*.{ts,tsx}',
        'server/**/*.ts',
        'scripts/chat.ts',
        'scripts/desktop.ts',
      ],
      reporter: ['text', 'html', 'json-summary', 'json'],
      thresholds: { lines: 100, functions: 100, branches: 100, statements: 100 },
    },
  },
})
