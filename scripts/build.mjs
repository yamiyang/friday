import { chmod, readFile } from 'node:fs/promises'
import { build } from 'esbuild'

const settings = {
  platform: 'node',
  target: 'node22',
  format: 'esm',
  bundle: true,
  outdir: 'dist',
  outExtension: { '.js': '.mjs' },
}

await build({
  ...settings,
  entryPoints: { chat: 'scripts/chat.ts' },
  external: ['ws'],
})

// Bundle the pure JavaScript WebSocket implementation for the standalone CLI.
// Its CommonJS internals use require() for Node built-ins even in an ESM bundle.
const license = await readFile(new URL('../node_modules/ws/LICENSE', import.meta.url), 'utf8')
await build({
  ...settings,
  entryPoints: {
    desktop: 'scripts/desktop.ts',
    channel: 'server/being-plugins.ts',
    being: 'node_modules/@kinyo/being/bin/friday-being.mjs',
  },
  banner: {
    js: `/* ws\n${license}*/\nimport { createRequire } from 'node:module'; const require = createRequire(import.meta.url);`,
  },
  define: {
    'process.env.WS_NO_BUFFER_UTIL': 'true',
    'process.env.WS_NO_UTF_8_VALIDATE': 'true',
  },
})
await chmod('dist/desktop.mjs', 0o755)
