import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import { startChat } from '../server/shared'
const roots: string[] = []
const servers: Array<Awaited<ReturnType<typeof startChat>>> = []
afterEach(async () => {
  vi.unstubAllGlobals()
  for (const host of servers.splice(0)) await host.close()
  for (const path of roots.splice(0)) await rm(path, { recursive: true, force: true })
})
async function fixture(options: NodeJS.ProcessEnv = {}) {
  const root = await mkdtemp(join(tmpdir(), 'friday-host-'))
  roots.push(root)
  const dist = join(root, 'dist')
  const db = join(root, 'data', 'messages.db')
  await mkdir(join(dist, 'assets'), { recursive: true })
  await writeFile(join(dist, 'index.html'), '<title>Friday</title>')
  await writeFile(join(dist, 'assets', 'app-123.js'), 'export {}')
  await writeFile(join(dist, 'assets', 'app-123.css'), '.chat{}')
  await writeFile(join(dist, 'icon.svg'), '<svg/>')
  await writeFile(join(dist, '.env'), 'private')
  await writeFile(join(dist, 'geist-license.txt'), 'font license')
  await writeFile(join(dist, 'credentials.txt'), 'private')
  await writeFile(join(dist, 'server.js'), 'private')
  await writeFile(join(dist, 'debug.html'), 'private')
  await writeFile(join(dist, 'owner.json'), 'private')
  await writeFile(join(dist, 'assets', 'app.js.map'), 'private')
  await writeFile(join(root, 'private.js'), 'private')
  await symlink(join(root, 'private.js'), join(dist, 'assets', 'external.js'))
  await symlink(root, join(dist, 'external'))
  const env = { FRIDAY_DB: db, PORT: '0', ...options }
  const host = await startChat(env, dist)
  servers.push(host)
  const base = 'http://127.0.0.1:' + host.port
  return { base, db, dist, env, host }
}

test('serves the built app with restrictive headers and no exposed environment', async () => {
  const { base, db } = await fixture()
  expect((await readFile(db)).length).toBeGreaterThan(0)
  const res = await fetch(base + '/?invite=code')
  expect(res.status).toBe(200)
  expect(res.headers.get('content-type')).toContain('text/html')
  expect(res.headers.get('x-content-type-options')).toBe('nosniff')
  expect(res.headers.get('referrer-policy')).toBe('no-referrer')
  const csp = res.headers.get('content-security-policy')!
  expect(csp).not.toContain('[::1]')
  expect(csp).toContain("script-src 'self';")
  expect(csp).toContain("frame-ancestors 'none'")
  expect(csp).toContain("connect-src 'self' ws: wss: https: http://localhost:* http://127.0.0.1:*")
  expect(await res.text()).toBe('<title>Friday</title>')
  for (const [path, mime] of [
    ['assets/app-123.js?v=2', 'javascript'],
    ['assets/app-123.css', 'text/css'],
    ['icon.svg', 'image/svg+xml'],
    ['geist-license.txt', 'text/plain'],
  ] as const) {
    const asset = await fetch(base + '/' + path, { method: 'HEAD' })
    expect(asset.status).toBe(200)
    expect(asset.headers.get('content-type')).toContain(mime)
    expect(await asset.text()).toBe('')
  }
  expect((await fetch(base + '/', { method: 'POST' })).status).toBe(405)
  for (const path of [
    '.env',
    'owner.json',
    'credentials.txt',
    'server.js',
    'debug.html',
    'assets/app.js.map',
    'assets/external.js',
    'external/private.js',
    '%2e%2e%2fprivate.js',
    'agent/v1/info',
    'missing.png',
    'relay?cdn',
  ]) {
    const res = await fetch(base + '/' + path)
    expect(res.status, path).toBe(404)
    expect(await res.text()).not.toContain('private')
  }
})

test('WebSocket relay and NIP-11 metadata are confined to /relay', async () => {
  const { base } = await fixture({ HOST: '127.0.0.1', FRIDAY_CHAT_ORIGIN: 'https://chat.example' })
  const headers = { accept: 'application/nostr+json' }
  const info = await fetch(base + '/relay', { headers })
  expect(await info.json()).toMatchObject({ name: 'friday' })
  expect((await fetch(base + '/', { headers })).headers.get('content-type')).toContain('text/html')
  const ws = base.replace('http', 'ws')
  const bad = new WebSocket(ws + '/agent')
  await once(bad, 'error')
  const socket = new WebSocket(ws + '/relay')
  const [message] = await once(socket, 'message')
  expect(JSON.parse(String(message))[0]).toBe('AUTH')
})

test('the shared server cannot host an Agent even with legacy flags and credentials', async () => {
  const token = randomUUID()
  const { base } = await fixture({
    FRIDAY_WITH_AGENT: '1',
    FRIDAY_CHAT_TOKEN: token,
    FRIDAY_API_KEY: randomUUID(),
    FRIDAY_BASE_URL: 'https://provider.invalid/v1',
    FRIDAY_MODEL: 'obsolete',
  })
  const headers = { authorization: 'Bearer ' + token }
  for (const path of ['/agent/v1/info', '/local/default/v1/info', '/v1/info'])
    expect((await fetch(base + path, { headers })).status).toBe(404)
  expect((await fetch(base + '/agent/v1/run', { headers, method: 'POST' })).status).toBe(405)
})
test('invalid origin and missing frontend prevent startup', async () => {
  await expect(startChat({ FRIDAY_CHAT_ORIGIN: 'https://chat.example/path' })).rejects.toThrow(
    'FRIDAY_CHAT_ORIGIN',
  )
  const { dist, env } = await fixture()
  await rm(join(dist, 'index.html'))
  await expect(startChat(env, dist)).rejects.toThrow('index.html')
})
test('reports listen errors and releases resources', async () => {
  const { dist, host, env } = await fixture()
  await expect(startChat({ ...env, PORT: String(host.port) }, dist)).rejects.toMatchObject({
    code: 'EADDRINUSE',
  })
})

test('standalone relay keeps the disabled CDN route explicit', async () => {
  const { startRelay, SqliteEventStore } = await import('../apps/relay/src/index')
  const store = new SqliteEventStore(':memory:')
  const relay = await startRelay({ host: '127.0.0.1', port: 0, store })
  try {
    const result = await fetch(relay.url.replace('ws:', 'http:') + '/relay?cdn')
    expect(result.status).toBe(503)
    expect(result.headers.get('cache-control')).toBe('no-store')
  } finally {
    await relay.close()
    await store.close()
  }
})

test('a shared relay address must be a plain WebSocket URL', async () => {
  for (const relay of [
    'https://relay.example',
    'nonsense',
    'wss://a:b@relay.example',
    'wss://r.example/?k=1',
  ])
    await expect(startChat({ FRIDAY_RELAY: relay }, 'missing')).rejects.toThrow(
      'Invalid FRIDAY_RELAY',
    )
})
