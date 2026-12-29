import { defineConfig } from 'tsup'

export default defineConfig({
  entry: ['src/bin.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node22',
  clean: true,
  splitting: false,
  // Workspace packages ship TypeScript sources, so they must be bundled.
  noExternal: [/^@friday\//],
  // Keep `node:sqlite` intact (it has no un-prefixed alias).
  removeNodeProtocol: false,
})
