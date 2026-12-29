import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { request as sendRequest, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { bindAddress, createBridge } from '../src/index.js'

const token = randomUUID()
const env = {
  FRIDAY_CHAT_TOKEN: token,
  FRIDAY_BASE_URL: 'https://provider.invalid/v1',
  FRIDAY_MODEL: 'test-model',
  FRIDAY_API_KEY: randomUUID(),
}
const auth = { authorization: 'Bearer ' + token }
const origin = 'http://localhost:8080'
const session = randomUUID()
const roots: string[] = []
const servers: Server[] = []
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
async function workspace() {
  const root = await mkdtemp(join(tmpdir(), 'friday-test-'))
  roots.push(root)
  return root
}
afterEach(async () => {
  vi.unstubAllEnvs()
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

async function fixture(
  transport = vi.fn<typeof fetch>(),
  overrides: Record<string, string> = {},
  options: {
    turnMs?: number
    idleMs?: number
    maxSessions?: number
    maxStreamBytes?: number
    maxProviderBytes?: number
    persona?: { name: string; preferences: string }
  } = {},
) {
  const server = createBridge({ ...env, ...overrides }, { transport, ...options })
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const request = (path: string, init?: RequestInit) => fetch(base + path, init)
  const post = (path: string, data: unknown) =>
    request('/v1/' + path, {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify(data),
    })
  const run = (message = 'hello', id: string = session) => post('run', { session: id, message })
  return { request, post, run, base }
}
const usage = { completion_tokens: 3, prompt_tokens: 7 }
const text = (content = 'Hi') =>
  Response.json({ choices: [{ finish_reason: 'stop', message: { content } }], usage })
function tool(name: string, args: Record<string, unknown>) {
  const call = {
    id: 'same-provider-id',
    type: 'function',
    function: { name, arguments: JSON.stringify(args) },
  }
  return Response.json({
    choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [call] } }],
    usage,
  })
}

async function lines(response: Response) {
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toMatch(/^application\/x-ndjson/)
  return (await response.text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
}

test('rejects missing, unsafe and shared credentials or non-canonical browser origins at startup', () => {
  for (const override of [
    { FRIDAY_CHAT_TOKEN: '' },
    { FRIDAY_CHAT_TOKEN: 'short' },
    { FRIDAY_CHAT_TOKEN: env.FRIDAY_API_KEY },
    { FRIDAY_CHAT_TOKEN: token + ' ' },
    { FRIDAY_CHAT_ORIGIN: '*' },
    { FRIDAY_CHAT_ORIGIN: 'null' },
    { FRIDAY_CHAT_ORIGIN: origin + '/path' },
    { FRIDAY_CHAT_ORIGIN: 'ftp://localhost' },
    { FRIDAY_BASE_URL: 'http://unsafe.invalid' },
    { FRIDAY_MODEL: '' },
    { FRIDAY_API_KEY: '' },
    { FRIDAY_WORKSPACE: '/' },
  ])
    expect(() => createBridge({ ...env, ...override })).toThrow()
  expect(() => createBridge({})).toThrow()
})

test('profile display names are public while private preferences only enter the SDK prompt', async () => {
  const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(text())
  const persona = { name: 'Robin', preferences: 'Speak in short sentences.' }
  const { request, run } = await fixture(transport, {}, { persona })
  expect(await (await request('/v1/info', { headers: auth })).json()).toEqual({
    name: 'Robin',
    model: env.FRIDAY_MODEL,
    tools: [],
  })
  await lines(await run())
  const body = JSON.parse(String(transport.mock.calls[0]![1]!.body))
  expect(body.messages[0]).toEqual({
    role: 'system',
    content: expect.stringContaining(persona.preferences),
  })
})

test('entrypoint reads environment and starts the loopback server', async () => {
  for (const [name, value] of Object.entries({ ...env, PORT: '0', HOST: '127.0.0.1' }))
    vi.stubEnv(name, value)
  const { server } = await import('../src/server.js')
  servers.push(server)
  if (!server.listening) await once(server, 'listening')
  expect((server.address() as AddressInfo).address).toBe('127.0.0.1')
})

test('only the owner can inspect, submit or approve and info never exposes credentials', async () => {
  const { request } = await fixture()
  for (const [url, method] of [
    ['/v1/info', 'GET'],
    ['/v1/run', 'POST'],
    ['/v1/approve', 'POST'],
  ] as const) {
    for (const authorization of ['', token, 'Bearer ' + randomUUID(), 'Bearer wrong']) {
      const res = await request(url, { method, headers: { authorization } })
      expect(res.status).toBe(401)
      expect(await res.text()).not.toContain(token)
    }
  }
  const response = await request('/v1/info', { headers: auth })
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(await response.json()).toEqual({ name: 'Friday', model: 'test-model', tools: [] })
  expect((await request('/v1/info?token=' + token, { headers: auth })).status).toBe(404)
})

test('preflight and response only allow the configured exact browser origin', async () => {
  const custom = 'https://client.example'
  const { request } = await fixture(undefined, { FRIDAY_CHAT_ORIGIN: custom })
  for (const value of [origin, 'null', custom + '.evil']) {
    const response = await request('/v1/info', { headers: { ...auth, origin: value } })
    expect(response.status).toBe(403)
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
  }
  const check = await request('/v1/run', { method: 'OPTIONS', headers: { origin: custom } })
  expect(check.status).toBe(204)
  expect(check.headers.get('access-control-allow-origin')).toBe(custom)
  expect(check.headers.get('access-control-allow-headers')?.toLowerCase()).toContain(
    'authorization',
  )
  const info = await request('/v1/info', { headers: { ...auth, origin: custom } })
  expect(info.headers.get('access-control-allow-origin')).toBe(custom)
  expect((await request('/v1/run', { method: 'OPTIONS' })).status).toBe(401)
})

test('malformed, oversized or untyped requests cannot invoke the SDK', async () => {
  const transport = vi.fn<typeof fetch>()
  const { request, post, run } = await fixture(transport)
  expect((await request('/v1/run', { method: 'POST', headers: auth, body: '{}' })).status).toBe(415)
  expect(
    (
      await request('/v1/run', {
        method: 'POST',
        headers: { ...auth, 'content-type': 'application/json' },
        body: '{',
      })
    ).status,
  ).toBe(400)
  for (const bad of [
    null,
    [],
    {},
    { session: 'bad', message: 'ok' },
    { session, message: 0 },
    { session, message: '  ' },
    { session, message: 'x'.repeat(12001) },
  ])
    expect((await post('run', bad)).status).toBe(400)
  expect((await run('x'.repeat(70000))).status).toBe(413)
  expect((await post('approve', { session, id: randomUUID(), allow: 'false' })).status).toBe(400)
  expect((await post('approve', { session, id: 'x', allow: true })).status).toBe(400)
  expect((await post('unknown', {})).status).toBe(404)
  expect(transport).not.toHaveBeenCalled()
})

test('streams provider events through the SDK and scopes conversation history by UUID', async () => {
  const frames = [
    { choices: [{ finish_reason: null, delta: { role: 'assistant', content: '' } }] },
    { choices: [{ finish_reason: null, delta: { reasoning_content: 'Checking', content: '' } }] },
    { choices: [{ finish_reason: null, delta: { content: '你' } }] },
    { choices: [{ finish_reason: null, delta: { content: ' ' } }] },
    { choices: [{ finish_reason: null, delta: { content: '好' } }] },
    { choices: [{ finish_reason: 'stop', delta: { content: '' } }], usage },
  ]
  const sse = frames.map((f) => 'data: ' + JSON.stringify(f) + '\n\n').join('') + 'data: [DONE]\n\n'
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(sse, { headers: { 'content-type': 'text/event-stream' } }))
    .mockImplementation(async () => text())
  const { run } = await fixture(transport)
  expect(await lines(await run())).toEqual([
    { type: 'thinking' },
    { type: 'reasoning', text: 'Checking' },
    { type: 'text', text: '你' },
    { type: 'text', text: ' ' },
    { type: 'text', text: '好' },
    { type: 'done', steps: 1, used: 3 },
  ])
  await lines(await run('continue'))
  await lines(await run('another', randomUUID()))
  const [url, init] = transport.mock.calls[0]!
  expect(url).toBe(env.FRIDAY_BASE_URL + '/chat/completions')
  expect(new Headers(init!.headers).get('authorization')).toBe('Bearer ' + env.FRIDAY_API_KEY)
  const body = (i: number) => JSON.parse(String(transport.mock.calls[i]![1]!.body))
  expect(body(0)).toMatchObject({ stream: true, model: env.FRIDAY_MODEL })
  expect(body(0)).not.toHaveProperty('tools')
  expect(body(1).messages.slice(1)).toEqual([
    { role: 'user', content: 'hello' },
    { role: 'assistant', content: '你 好' },
    { role: 'user', content: 'continue' },
  ])
  expect(body(2).messages.slice(1)).toEqual([{ role: 'user', content: 'another' }])
})

test('ungranted tools and provider failures cannot leak errors or secrets', async () => {
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(tool('fs_read', { path: 'file' }))
    .mockRejectedValueOnce(new Error(env.FRIDAY_API_KEY))
  const { run } = await fixture(transport)
  for (const code of ['PROVIDER_RESPONSE', 'PROVIDER_NETWORK'])
    expect(await lines(await run())).toEqual([{ type: 'thinking' }, { type: 'error', code }])
})

async function pending(response: Response) {
  const reader = response.body!.getReader()
  let buffer = ''
  while (!buffer.includes('"type":"approval"')) {
    const item = await reader.read()
    if (item.done) throw Error('No approval: ' + buffer)
    buffer += Buffer.from(item.value).toString()
  }
  const events = buffer
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  return {
    reader,
    events,
    id: events.at(-1).id,
    async finish() {
      let rest = ''
      for (;;) {
        const { done, value } = await reader.read()
        if (done)
          return rest
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line))
        rest += Buffer.from(value).toString()
      }
    },
  }
}

const args = { path: 'notes.txt', content: 'approved text' }
test('real LocalBody approval is tied to one session and action and is consumed once', async () => {
  const root = await workspace()
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(tool('fs_write', args))
    .mockResolvedValueOnce(tool('fs_read', { path: args.path }))
    .mockResolvedValueOnce(text('Saved'))
  const { request, run, post } = await fixture(transport, { FRIDAY_WORKSPACE: root })
  expect(await (await request('/v1/info', { headers: { origin, ...auth } })).json()).toEqual({
    model: 'test-model',
    name: 'Friday',
    tools: ['fs.read', 'fs.write'],
  })
  const turn = await pending(await run())
  const id = turn.id
  expect(turn.events).toEqual([
    { type: 'thinking' },
    { type: 'tool', id, name: 'fs.write', args },
    { type: 'approval', id, name: 'fs.write', args },
  ])
  const approve = { session, id, allow: true }
  expect((await run()).status).toBe(409)
  expect((await post('approve', { ...approve, session: randomUUID() })).status).toBe(409)
  expect((await post('approve', { ...approve, id: randomUUID() })).status).toBe(409)
  await expect(readFile(join(root, args.path))).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await (await post('approve', approve)).json()).toEqual({ ok: true })
  expect((await post('approve', approve)).status).toBe(409)
  const rest = await turn.finish()
  const readId = rest[2].id
  expect(readId).not.toBe(id)
  expect(rest).toEqual([
    { type: 'result', id, name: 'fs.write', result: 'written' },
    { type: 'thinking' },
    { type: 'tool', id: readId, name: 'fs.read', args: { path: args.path } },
    { type: 'result', id: readId, name: 'fs.read', result: args.content },
    { type: 'thinking' },
    { type: 'text', text: 'Saved' },
    { type: 'done', used: 9, steps: 3 },
  ])
  expect(await readFile(join(root, args.path), 'utf8')).toBe(args.content)
})

test('denial and timeouts do not mutate files or leave a usable approval', async () => {
  const root = await workspace()
  const transport = vi.fn<typeof fetch>().mockImplementation(async () => tool('fs_write', args))
  const { run, post } = await fixture(transport, { FRIDAY_WORKSPACE: root }, { turnMs: 200 })
  await writeFile(join(root, args.path), 'original')
  const denied = await pending(await run())
  expect((await post('approve', { session, id: denied.id, allow: false })).status).toBe(200)
  expect(await denied.finish()).toEqual([{ type: 'error', code: 'DENIED' }])
  const timed = await pending(await run())
  expect(await timed.finish()).toEqual([{ type: 'error', code: 'TIMEOUT' }])
  expect((await post('approve', { session, id: timed.id, allow: true })).status).toBe(409)
  expect(await readFile(join(root, args.path), 'utf8')).toBe('original')
})

test('disconnecting a stream cancels the live model request', async () => {
  const aborted = vi.fn()
  const transport = vi.fn<typeof fetch>().mockImplementation(
    (_url, init) =>
      new Promise((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => {
          aborted()
          reject(Error('cancelled'))
        })
      }),
  )
  const { run } = await fixture(transport)
  const response = await run()
  await response.body!.cancel()
  await vi.waitFor(() => expect(aborted).toHaveBeenCalledOnce())
})

test('server enforces session capacity and evicts history after inactivity', async () => {
  const transport = vi.fn<typeof fetch>().mockImplementation(async () => text())
  const { run } = await fixture(transport, {}, { idleMs: 80, maxSessions: 1 })
  await lines(await run('first'))
  expect((await run('next', randomUUID())).status).toBe(429)
  await delay(120)
  await lines(await run('second'))
  expect(JSON.parse(String(transport.mock.calls[1]![1]!.body)).messages).toHaveLength(2)
})

test('oversized model output terminates the turn', async () => {
  const { run } = await fixture(
    vi.fn<typeof fetch>().mockResolvedValueOnce(text('A'.repeat(5000))),
    {},
    { maxStreamBytes: 200 },
  )
  expect(await lines(await run())).toEqual([
    { type: 'thinking' },
    { type: 'error', code: 'OUTPUT_LIMIT' },
  ])
})

test('model configuration cannot be omitted when only owner token is provided', () => {
  expect(() => createBridge({ FRIDAY_CHAT_TOKEN: token })).toThrow('INVALID_CONFIG')
})

test('default listen address is loopback and blank host cannot bind every interface', () => {
  expect(bindAddress({})).toEqual({ host: '127.0.0.1', port: 8788 })
  expect(bindAddress({ HOST: '' })).toEqual({ host: '127.0.0.1', port: 8788 })
})

test('invalid tool arguments from the provider never reach the browser', async () => {
  const root = await workspace()
  const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(tool('fs_read', { path: 42 }))
  const { run } = await fixture(transport, { FRIDAY_WORKSPACE: root })
  expect(await lines(await run())).toEqual([
    { type: 'thinking' },
    { type: 'error', code: 'RUN_FAILED' },
  ])
})

test('replacing the workspace cannot grant the agent access to new files', async () => {
  const root = await workspace()
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(tool('fs_read', { path: 'private.txt' }))
  const { run } = await fixture(transport, { FRIDAY_WORKSPACE: root })
  const other = await workspace()
  await writeFile(join(other, 'private.txt'), 'private')
  await rm(root, { recursive: true })
  await symlink(other, root)
  expect((await run()).status).toBe(503)
  expect(transport).not.toHaveBeenCalled()
})

test('rejects oversized upstream frames before provider parsing', async () => {
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      new Response(' '.repeat(2048), { headers: { 'content-type': 'text/event-stream' } }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(new Response('sensitive', { status: 500 }))
  const { run } = await fixture(transport, {}, { maxProviderBytes: 1024 })
  expect(await lines(await run())).toEqual([
    { type: 'thinking' },
    { type: 'error', code: 'OUTPUT_LIMIT' },
  ])
  for (const code of ['PROVIDER_RESPONSE', 'PROVIDER_UNAVAILABLE'])
    expect(await lines(await run())).toEqual([{ type: 'thinking' }, { type: 'error', code }])
})

test('disconnecting with an approval outstanding expires the decision', async () => {
  const root = await workspace()
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(tool('fs_write', args))
    .mockResolvedValueOnce(text())
  const { run, post } = await fixture(transport, { FRIDAY_WORKSPACE: root })
  const turn = await pending(await run())
  await turn.reader.cancel()
  await vi.waitFor(async () => expect((await run()).status).toBe(200))
  expect((await post('approve', { session, id: turn.id, allow: true })).status).toBe(409)
  await expect(readFile(join(root, args.path))).rejects.toMatchObject({ code: 'ENOENT' })
})

test('multiple Authorization headers never authorize one browser request', async () => {
  const { base } = await fixture()
  const status = await new Promise<number | undefined>((resolve, reject) => {
    const req = sendRequest(base + '/v1/info', (response) => {
      response.resume()
      resolve(response.statusCode)
    })
    req.setHeader('Authorization', [auth.authorization, 'Bearer ' + randomUUID()])
    req.on('error', reject)
    req.end()
  })
  expect(status).toBe(401)
})

test('a key accidentally supplied as the public model name cannot be disclosed', () => {
  expect(() => createBridge({ ...env, FRIDAY_MODEL: env.FRIDAY_API_KEY })).toThrow('FRIDAY_MODEL')
})

test('official client receives approval while streaming and can resume the turn', async () => {
  const { probe, runAgent, approve } = await import('../../pwa/src/agent.js')
  const root = await workspace()
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(tool('fs_write', args))
    .mockResolvedValueOnce(text('Saved'))
  const { base } = await fixture(transport, { FRIDAY_WORKSPACE: root })
  const config = { url: base, token }
  expect((await probe(config)).tools).toEqual(['fs.read', 'fs.write'])
  const events: string[] = []
  const decisions: Promise<void>[] = []
  await runAgent(
    config,
    session,
    'write a note',
    (event) => {
      events.push(event.type)
      if (event.type === 'approval') decisions.push(approve(config, session, event.id, true))
    },
    AbortSignal.timeout(3000),
  )
  await Promise.all(decisions)
  expect(events).toEqual(['thinking', 'tool', 'approval', 'result', 'thinking', 'text', 'done'])
  expect(await readFile(join(root, args.path), 'utf8')).toBe(args.content)
})

test.each([
  [400, 'PROVIDER_REQUEST'],
  [401, 'PROVIDER_AUTH'],
  [403, 'PROVIDER_AUTH'],
  [404, 'PROVIDER_REQUEST'],
  [408, 'TIMEOUT'],
  [429, 'PROVIDER_RATE_LIMIT'],
  [502, 'PROVIDER_UNAVAILABLE'],
  [504, 'TIMEOUT'],
] as const)(
  'maps provider status %i to a safe error without leaking the response or poisoning subsequent turns',
  async (status, code) => {
    const transport = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(env.FRIDAY_API_KEY, { status }))
      .mockResolvedValueOnce(text())
    const { run } = await fixture(transport)
    expect(await lines(await run())).toEqual([{ type: 'thinking' }, { type: 'error', code }])
    expect(await lines(await run())).toEqual([
      { type: 'thinking' },
      { type: 'text', text: 'Hi' },
      { type: 'done', used: 3, steps: 1 },
    ])
    expect(transport).toHaveBeenCalledTimes(2)
  },
)

test('a personal brain never inherits operator host tools or legacy instructions', async () => {
  const root = await workspace()
  const transport = vi.fn<typeof fetch>().mockResolvedValueOnce(text())
  const options = {
    brain: { identity: { name: 'Cam', gender: '', persona: 'Reader' }, skills: [], mcp: [] },
    persona: { name: 'Legacy', preferences: 'unrelated instructions' },
  }
  const { run, request } = await fixture(transport, { FRIDAY_WORKSPACE: root }, options)
  const metadata = await (await request('/v1/info', { headers: auth })).json()
  expect(metadata).toEqual({ name: 'Cam', model: env.FRIDAY_MODEL, tools: [] })
  await lines(await run())
  const input = JSON.parse(String(transport.mock.calls[0]![1]!.body))
  expect(input.tools).toBeUndefined()
  expect(input.messages[0].content).toContain('Cam')
  expect(input.messages[0].content).not.toContain('unrelated instructions')
})
