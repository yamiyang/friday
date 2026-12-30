import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { WebSocket } from 'ws'
import { startChat } from '../server/host'
import { type AgentEvent, approve, probe, runAgent } from '../apps/pwa/src/agent'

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

test('same-origin Agent bridge authenticates owner requests independently', async () => {
  const token = randomUUID()
  const { base } = await fixture({
    FRIDAY_WITH_AGENT: '1',
    FRIDAY_CHAT_TOKEN: token,
    FRIDAY_API_KEY: randomUUID(),
    FRIDAY_BASE_URL: 'https://provider.invalid/v1',
    FRIDAY_MODEL: 'test-model',
  })
  const url = base + '/agent'
  expect((await fetch(url + '/v1/info')).status).toBe(401)
  expect(
    (
      await fetch(url + '/v1/info', {
        headers: { authorization: 'Bearer ' + token, origin: 'https://attacker.example' },
      })
    ).status,
  ).toBe(403)
  expect(await probe({ url, token })).toEqual({
    name: 'Friday',
    model: 'test-model',
    tools: ['introspect'],
  })
  expect((await fetch(base + '/v1/info')).status).toBe(404)
})

test('invalid origin, missing frontend, and invalid Agent config prevent startup', async () => {
  await expect(startChat({ FRIDAY_CHAT_ORIGIN: 'https://chat.example/path' })).rejects.toThrow(
    'FRIDAY_CHAT_ORIGIN',
  )
  const { dist, env } = await fixture()
  await expect(startChat({ ...env, FRIDAY_WITH_AGENT: '1' }, dist)).rejects.toThrow(
    'FRIDAY_CHAT_TOKEN',
  )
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

test('the browser SDK can approve a live tool call through the embedded Agent', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'friday-chat-tool-'))
  roots.push(workspace)
  const token = randomUUID()
  const args = { path: 'scratch.txt', content: 'approved' }
  const tool = {
    id: 'mock-id',
    type: 'function',
    function: { name: 'fs_write', arguments: JSON.stringify(args) },
  }
  const usage = { completion_tokens: 3, prompt_tokens: 7 }
  // Capture a fake model transport at bridge startup, then talk to the host over real HTTP.
  const model = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({
        choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [tool] } }],
        usage,
      }),
    )
    .mockResolvedValueOnce(
      Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'Saved' } }], usage }),
    )
  vi.stubGlobal('fetch', model)
  const { base } = await fixture({
    FRIDAY_WITH_AGENT: '1',
    FRIDAY_CHAT_TOKEN: token,
    FRIDAY_API_KEY: randomUUID(),
    FRIDAY_BASE_URL: 'https://provider.invalid/v1',
    FRIDAY_MODEL: 'test-model',
    FRIDAY_WORKSPACE: workspace,
  })
  vi.unstubAllGlobals()
  const config = { url: base + '/agent', token }
  const session = randomUUID()
  const received: AgentEvent[] = []
  let action: string | undefined
  const run = runAgent(
    config,
    session,
    'write scratch.txt',
    (event) => {
      received.push(event)
      if (event.type === 'approval') action = event.id
    },
    AbortSignal.timeout(5000),
  )
  await vi.waitFor(() => expect(action).toBeTypeOf('string'))
  await expect(readFile(join(workspace, args.path))).rejects.toMatchObject({ code: 'ENOENT' })
  await approve(config, session, action!, true)
  await run
  expect(model).toHaveBeenCalledTimes(2)
  expect(await readFile(join(workspace, args.path), 'utf8')).toBe(args.content)
  expect(received.map((event) => event.type)).toEqual([
    'thinking',
    'tool',
    'approval',
    'result',
    'thinking',
    'text',
    'done',
  ])
})
