import { mkdir, readdir, readFile } from 'node:fs/promises'
import type { RequestListener } from 'node:http'
import { dirname, extname, join } from 'node:path'

import { SqliteEventStore, startRelay } from '../apps/relay/src/index'
import type { createPersonal } from './personal'

const csp = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "connect-src 'self' ws: wss: https: http://localhost:* http://127.0.0.1:*",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ')

const mime = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.ico', 'image/x-icon'],
  ['.webmanifest', 'application/manifest+json'],
  ['.woff2', 'font/woff2'],
  ['.webp', 'image/webp'],
])

// Build a small in-memory snapshot at startup. No request URL becomes a filesystem path.
async function loadAssets(root: string, meta: string) {
  const files = new Map<string, { type: string; content: Buffer }>()
  async function visit(prefix: string) {
    for (const item of await readdir(join(root, prefix), { withFileTypes: true })) {
      const name = item.name
      if (!prefix && name === 'assets' && item.isDirectory()) {
        await visit('assets/')
        continue
      }
      const extension = extname(name)
      if (extension === '.txt' && !/^geist(-mono)?-license\.txt$/.test(name)) continue
      if (extension === '.html' && name !== 'index.html') continue
      if (!prefix && extension === '.js' && !/^(sw|registerSW|workbox-[\w-]+)\.js$/.test(name))
        continue
      const type = mime.get(extension)
      if (!item.isFile() || !type || !/^\w[\w.-]*$/.test(name)) continue
      let content = await readFile(join(root, prefix, name))
      if (extension === '.html')
        content = Buffer.from(content.toString().replace('</head>', meta + '</head>'))
      files.set('/' + prefix + name, { type, content })
    }
  }
  await visit('')
  if (!files.has('/index.html'))
    throw new Error('Missing index.html. Build the web client before starting Friday Chat.')
  return files
}

/** People on different computers need the same relay. Without one, this server is the relay. */
function sharedRelay(value: string | undefined) {
  if (!value) return
  const url = URL.canParse(value) ? new URL(value) : undefined
  if (
    !url ||
    !['ws:', 'wss:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error('Invalid FRIDAY_RELAY')
  return url.href
}

export async function startChat(
  env: NodeJS.ProcessEnv,
  root = 'apps/pwa/dist',
  local?: (options: Parameters<typeof createPersonal>[0]) => ReturnType<typeof createPersonal>,
) {
  const host = env.HOST || '127.0.0.1'
  const port = Number(env.PORT || '8080')
  const path = env.FRIDAY_DB || '.data/messages.db'
  const origin = env.FRIDAY_CHAT_ORIGIN ?? 'http://localhost:8080'
  if (!/^https?:\/\//.test(origin) || !URL.canParse(origin) || new URL(origin).origin !== origin)
    throw new Error('Invalid FRIDAY_CHAT_ORIGIN')
  const meeting = sharedRelay(env.FRIDAY_RELAY)
  const meta = [
    ...(local ? ['<meta name="friday-mode" content="personal">'] : []),
    ...(meeting ? [`<meta name="friday-relay" content="${meeting}">`] : []),
  ]
  const files = await loadAssets(root, meta.join(''))
  const personal = local?.({ host, port, origin, db: path, relay: meeting })
  const http: RequestListener = (req, res) => {
    res.setHeader('content-security-policy', csp)
    res.setHeader('x-content-type-options', 'nosniff')
    res.setHeader('referrer-policy', 'no-referrer')
    res.setHeader('cache-control', 'no-cache')
    const target = req.url!
    if (personal && target.startsWith('/local/')) {
      personal.handle(req, res)
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' }).end()
      return
    }
    const route = target.split('?', 1)[0]!
    const file = files.get(route === '/' ? '/index.html' : route)
    if (!file) {
      res.writeHead(404).end()
      return
    }
    res.writeHead(200, { 'content-type': file.type, 'content-length': file.content.length })
    res.end(file.content)
  }
  async function listen() {
    let store: SqliteEventStore | undefined
    try {
      await mkdir(dirname(path), { recursive: true, mode: 0o700 })
      store = new SqliteEventStore(path)
      const url = origin.replace(/^http/, 'ws') + '/relay'
      const relay = await startRelay({ store, host, port, url, http })
      return { store, relay }
    } catch (error) {
      await personal?.close()
      await store?.close()
      throw error
    }
  }
  const { store, relay } = await listen()
  return {
    port: relay.port,
    async close() {
      await personal?.close()
      await relay.close()

      await store.close()
    },
  }
}
