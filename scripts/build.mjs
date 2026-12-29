import { build } from 'esbuild'
await build({
  entryPoints: { chat: 'scripts/chat.ts', server: 'apps/bridge/src/server.ts' },
  platform: 'node',
  target: 'node22',
  format: 'esm',
  bundle: true,
  external: ['ws'],
  outdir: 'dist',
  outExtension: { '.js': '.mjs' },
})
