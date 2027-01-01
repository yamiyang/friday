import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      {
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
          name: 'node',
          server: { deps: { external: ['node:sqlite'] } },
          include: [
            'packages/*/test/**/*.test.ts',
            'apps/*/test/*.test.ts',
            'tests/**/*.test.ts',
          ],
          testTimeout: 20_000,
          hookTimeout: 20_000,
        },
      },
      {
        // The interface is drawn by Kinyo, so it needs a real canvas and real input events.
        root: 'apps/pwa',
        // Scan the app up front. A late discovery would reload the page during a test.
        optimizeDeps: {
          entries: ['src/main.tsx', 'test/ui/*.tsx'],
          // Bundle the core here. The node project already measures its coverage, and merging
          // a second source map of the same file reports covered statements as missed.
          include: ['@kinyo/ui/jsx-dev-runtime', '@friday/core'],
          // Vite does not notice source changes in bundled workspace packages.
          force: true,
        },
        test: {
          name: 'ui',
          include: ['test/ui/**/*.test.tsx'],
          testTimeout: 20_000,
          browser: {
            enabled: true,
            headless: true,
            screenshotFailures: false,
            provider: playwright({
              launchOptions: {
                executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
              },
              actionTimeout: 5000,
            }),
            instances: [{ browser: 'chromium', viewport: { width: 1180, height: 1400 } }],
          },
        },
      },
    ],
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
