import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFridaySession, type Body, type BodyRequest } from '@friday/agent'
import { afterEach, expect, test, vi } from 'vitest'
import { bindMcp, readCatalog, type Catalog } from '../src/capabilities'

const skill = { id: 'writing', name: 'Writing', instructions: 'Write concise prose.' }
const entry = {
  id: 'forecast',
  name: 'Forecast',
  url: 'https://weather.invalid/mcp',
  tool: 'get_weather',
  fields: ['city'],
}
const catalog: Catalog = { skills: [skill], mcp: [entry] }
const roots: string[] = []
const servers: Server[] = []
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})
async function home() {
  const root = await mkdtemp(join(tmpdir(), 'friday-catalog-'))
  roots.push(root)
  return { root, file: join(root, 'capabilities.json') }
}

test('the fixed catalog is optional and returns validated detached entries', async () => {
  const { root, file } = await home()
  expect(readCatalog(root)).toEqual({ skills: [], mcp: [] })
  await writeFile(file, JSON.stringify(catalog))
  expect(readCatalog(root)).toEqual(catalog)
  await writeFile(file, JSON.stringify({ skills: [skill] }))
  expect(readCatalog(root)).toEqual({ skills: [skill], mcp: [] })
  for (const url of [
    'http://localhost:8081/mcp',
    'http://127.0.0.1/mcp',
    'http://[::1]/mcp',
    'https://example.invalid/mcp',
  ]) {
    const valid = { ...entry, url, fields: [], protocolVersion: '2025-11-25' }
    await writeFile(file, JSON.stringify({ mcp: [valid] }))
    expect(readCatalog(root)).toEqual({ skills: [], mcp: [valid] })
  }
  expect(bindMcp([], new AbortController().signal)).toEqual({})
})

test('bad catalogs are rejected as a unit without echoing paths, endpoints or values', async () => {
  const { root, file } = await home()
  const many = Array.from({ length: 13 }, (_, i) => ({ ...skill, id: 'id-' + i }))
  for (const invalid of [
    null,
    [],
    { extra: 1 },
    { skills: null },
    { mcp: {} },
    { skills: many },
    { skills: [skill, skill] },
    { mcp: [entry, entry] },
    { skills: [null] },
    ...[
      { id: 'bad.id' },
      { id: '1x' },
      { id: 'x'.repeat(33) },
      { name: ' ' },
      { name: 'x'.repeat(81) },
      { instructions: '' },
      { instructions: 'x'.repeat(2001) },
      { script: 'danger' },
    ].map((bad) => ({ skills: [{ ...skill, ...bad }] })),
    ...[
      { headers: { authorization: 'secret' } },
      { tool: 'unsafe name' },
      { fields: [null] },
      { fields: ['a', 'a'] },
      { fields: ['constructor'] },
      { fields: ['__proto__'] },
      { fields: ['prototype'] },
      { fields: 'city' },
      { fields: Array.from({ length: 17 }, (_, i) => 'x' + i) },
      { protocolVersion: '2021-01-01' },
    ].map((bad) => ({ mcp: [{ ...entry, ...bad }] })),
    ...[
      'https://u:p@host.invalid',
      'https://host.invalid/mcp?secret',
      'https://host.invalid/mcp#secret',
      'ws://localhost/mcp',
      'file:///tmp/tool',
      'http://localhost.evil/mcp',
      'http://192.168.1.1/mcp',
      'not a url',
      'https://bad\\host',
      'https://example.invalid/ a',
    ].map((url) => ({ mcp: [{ ...entry, url }] })),
  ]) {
    await writeFile(file, JSON.stringify(invalid))
    expect(() => readCatalog(root)).toThrow(/^INVALID_CAPABILITIES$/)
  }
  for (const value of ['{broken', Buffer.from([0xff]), Buffer.alloc(140000)]) {
    await writeFile(file, value)
    expect(() => readCatalog(root)).toThrow(/^INVALID_CAPABILITIES$/)
  }
  await rm(file)
  await mkdir(file)
  expect(() => readCatalog(root)).toThrow(/^INVALID_CAPABILITIES$/)
  await rm(file, { recursive: true })
  await symlink(join(root, 'other'), file)
  expect(() => readCatalog(root)).toThrow(/^INVALID_CAPABILITIES$/)
  expect(() =>
    bindMcp([{ ...entry, url: 'http://example.invalid' }], new AbortController().signal),
  ).toThrow()
})

const scope = {
  tenant: 'tenant',
  workspace: 'demo',
  principal: 'owner',
  session: 'one',
  run: 'turn/1',
}
const hex = () => randomBytes(32).toString('hex')
function execution(body: Body): BodyRequest {
  const operationId = hex()
  return {
    version: 1,
    scope,
    manifestDigest: hex(),
    bodyId: body.id,
    operationId,
    executionId: operationId + '/1',
    attempt: 1,
    action: { name: 'mcp.forecast', args: { city: 'Paris' } },
  }
}
async function invoke(body: Body, req = execution(body), signal = new AbortController().signal) {
  const events = []
  for await (const event of body.execute(req, signal)) events.push(event)
  return events
}

function successful(id: string, text = 'mild') {
  return {
    jsonrpc: '2.0',
    id,
    result: { resultType: 'complete', content: [{ type: 'text', text }], isError: false },
  }
}
const transport = () =>
  vi
    .fn<typeof fetch>()
    .mockImplementation(async (_url, init) =>
      Response.json(successful(JSON.parse(String(init!.body)).id)),
    )
const turn = () => new AbortController().signal

async function listen() {
  const received: { headers: IncomingHttpHeaders; method: string; rpc: Record<string, unknown> }[] =
    []
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk)
    const rpc = JSON.parse(Buffer.concat(chunks).toString() || '{}')
    received.push({ method: req.method!, headers: req.headers, rpc })
    if (req.method === 'DELETE') {
      res.writeHead(204).end()
      return
    }
    if (rpc.method === 'notifications/initialized') {
      res.writeHead(202).end()
      return
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    if (rpc.method === 'initialize') {
      res.setHeader('Mcp-Session-Id', 'mock-server-session')
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: rpc.id,
          result: {
            protocolVersion: '2025-11-25',
            capabilities: { tools: {} },
            serverInfo: { name: 'mock', version: '1' },
          },
        }),
      )
      return
    }
    res.end(JSON.stringify(successful(rpc.id, 'sunny')))
  })
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { url: 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/mcp', received }
}

test('real SDK requires approval before the pinned modern MCP POST and consumes a text receipt', async () => {
  const { url, received } = await listen()
  const entries = [{ ...entry, url, fields: ['city'] }]
  const config = bindMcp(entries, turn())
  expect(config.grants).toEqual(['mcp.forecast'])
  expect(config.tools).toEqual([
    { name: 'mcp.forecast', fields: ['city'], write: true, approval: true },
  ])
  entries[0]!.url = 'https://untrusted.invalid'
  entries[0]!.fields.push('password')
  const usage = { prompt_tokens: 4, completion_tokens: 2 }
  const call = () =>
    Response.json({
      choices: [
        {
          finish_reason: 'tool_calls',
          message: {
            tool_calls: [
              {
                id: 'approval-required',
                type: 'function',
                function: { name: 'mcp_forecast', arguments: '{"city":"Oslo"}' },
              },
            ],
          },
        },
      ],
      usage,
    })
  const model = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(call())
    .mockResolvedValueOnce(call())
    .mockResolvedValueOnce(
      Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'sunny' } }], usage }),
    )
  const sdk = createFridaySession({
    baseURL: 'https://mock.invalid/v1',
    apiKey: randomUUID(),
    model: 'mock',
    transport: model,
    ...config,
  })
  expect((await sdk.send('check', async () => false)).output).toBe('denied')
  expect(received).toHaveLength(0)
  const review = vi.fn(async () => true)
  const state = await sdk.send('check', review)
  expect(state.status).toBe('completed')
  expect(review).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ name: 'mcp.forecast', args: { city: 'Oslo' } }),
  )
  expect(state.history[0]?.result).toBe('sunny')
  expect(received).toHaveLength(1)
  const { headers, rpc, method } = received[0]!
  expect(method).toBe('POST')
  expect(headers).toMatchObject({
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': '2026-07-28',
    'mcp-method': 'tools/call',
    'mcp-name': entry.tool,
  })
  expect(headers.authorization).toBeUndefined()
  expect(headers.cookie).toBeUndefined()
  expect(rpc).toEqual({
    jsonrpc: '2.0',
    id: expect.any(String),
    method: 'tools/call',
    params: {
      name: entry.tool,
      arguments: { city: 'Oslo' },
      _meta: {
        'io.modelcontextprotocol/protocolVersion': '2026-07-28',
        'io.modelcontextprotocol/clientInfo': { name: 'friday-chat', version: expect.any(String) },
        'io.modelcontextprotocol/clientCapabilities': {},
      },
    },
  })
  const followup = JSON.parse(String(model.mock.calls[2]![1]!.body))
  expect(followup.messages.at(-1)).toMatchObject({ role: 'tool', content: 'sunny' })
})

test('legacy streamable JSON establishes and terminates a distinct session after approval', async () => {
  const { url, received } = await listen()
  const { body } = bindMcp([{ ...entry, url, protocolVersion: '2025-11-25' }], turn)
  expect(await body!.capabilities(scope)).toEqual(['mcp.forecast'])
  expect(received).toEqual([])
  expect(await invoke(body!)).toMatchObject([{ type: 'completed', result: 'sunny' }])
  expect(received.map((r) => r.rpc.method ?? r.method)).toEqual([
    'initialize',
    'notifications/initialized',
    'tools/call',
    'DELETE',
  ])
  expect(received[0]!.rpc.params).toMatchObject({ protocolVersion: '2025-11-25', capabilities: {} })
  expect(received[1]!.rpc).not.toHaveProperty('id')
  for (const r of received.slice(1))
    expect(r.headers).toMatchObject({
      'mcp-session-id': 'mock-server-session',
      'mcp-protocol-version': '2025-11-25',
    })
  expect(received[2]!.rpc.params).toEqual({ name: entry.tool, arguments: { city: 'Paris' } })
})

test('the adapter rejects forged tool calls and keeps receipts isolated by body and session', async () => {
  const dispatch = transport()
  const { body: binding } = bindMcp([entry], turn(), dispatch)
  const body = binding!
  const req = execution(body)
  expect(await body.inspect(req.executionId)).toEqual({
    executionId: req.executionId,
    status: 'unknown',
  })
  await expect(invoke(body, req)).rejects.toThrow()
  await body.capabilities(scope)
  await expect(body.capabilities({ ...scope, session: 'other' })).rejects.toThrow()
  for (const override of [
    { scope: { ...scope, run: 'other' } },
    { version: 2 },
    { bodyId: 'other' },
    { manifestDigest: 'bad' },
    { operationId: 'bad' },
    { attempt: 2 },
    { executionId: 'other' },
    { action: { name: 'fs.read', args: { city: 'test' } } },
    ...[
      {},
      { city: 'test', extra: 'yes' },
      { city: 123 },
      { city: 'a\0b' },
      { city: 'x'.repeat(24576) },
    ].map((args) => ({ action: { name: 'mcp.forecast', args } })),
  ])
    await expect(invoke(body, { ...req, ...override } as BodyRequest)).rejects.toThrow()
  expect(dispatch).not.toHaveBeenCalled()
  const result = await invoke(body, req)
  expect(result).toEqual([{ executionId: req.executionId, type: 'completed', result: 'mild' }])
  expect(await invoke(body, req)).toEqual(result)
  expect(await body.inspect(req.executionId)).toEqual({
    executionId: req.executionId,
    status: 'completed',
    result: 'mild',
  })
  expect(dispatch).toHaveBeenCalledOnce()
  expect(dispatch.mock.calls[0]![1]).toMatchObject({ redirect: 'error', credentials: 'omit' })
  await body.cancel(req.executionId)
  req.action.args.city = 'Other'
  await expect(invoke(body, req)).rejects.toThrow()
  expect(dispatch).toHaveBeenCalledOnce()
})

test('protocol failures never replay a possible write or disclose raw error details', async () => {
  for (const respond of [
    () => Response.redirect('https://elsewhere.invalid', 307),
    () => new Response('private', { status: 401 }),
    () => new Response('data: unsupported', { headers: { 'content-type': 'text/event-stream' } }),
    () => new Response('broken', { headers: { 'content-type': 'application/json' } }),
    () => new Response(null, { headers: { 'content-type': 'application/json' } }),
    () => Response.json(null),
    () => Response.json(successful('wrong-id')),
    (id: string) => Response.json({ ...successful(id), jsonrpc: '1.0' }),
    (id: string) =>
      Response.json({ jsonrpc: '2.0', id, error: { code: -32000, message: 'secret' } }),
    (id: string) =>
      Response.json({
        jsonrpc: '2.0',
        id,
        result: { content: [{ type: 'image', data: 'private' }] },
      }),
    (id: string) =>
      Response.json({ jsonrpc: '2.0', id, result: { resultType: 'input_required', content: [] } }),
    (id: string) => Response.json(successful(id, 'x'.repeat(25000))),
    (id: string) => Response.json(successful(id, 'x'.repeat(70000))),
    () => {
      throw Error('private')
    },
  ]) {
    const dispatch = vi
      .fn<typeof fetch>()
      .mockImplementation(async (_url, init) => respond(JSON.parse(String(init!.body)).id))
    const body = bindMcp([entry], turn(), dispatch).body!
    await body.capabilities(scope)
    const req = execution(body)
    const failed = await invoke(body, req)
    expect(failed).toEqual([{ type: 'failed', executionId: req.executionId, retryable: false }])
    expect(await invoke(body, req)).toEqual(failed)
    expect(dispatch).toHaveBeenCalledOnce()
    expect((await body.inspect(req.executionId)).status).toBe('failed')
  }
})

test('tool-level errors and multi-text results remain bounded and distinct from transport failure', async () => {
  let count = 0
  const dispatch = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
    const { id } = JSON.parse(String(init!.body))
    return Response.json({
      jsonrpc: '2.0',
      id,
      result: {
        isError: count++ === 0,
        content: [
          { type: 'text', text: 'first' },
          { type: 'text', text: 'second' },
        ],
      },
    })
  })
  const body = bindMcp([entry], turn(), dispatch).body!
  await body.capabilities(scope)
  expect(await invoke(body)).toMatchObject([{ type: 'completed', result: 'MCP_TOOL_ERROR' }])
  expect(await invoke(body)).toMatchObject([{ type: 'completed', result: 'first\nsecond' }])
})

test('cancellation propagates from the turn, SDK signal or execution handle and never retries', async () => {
  for (const source of ['turn', 'sdk', 'cancel']) {
    const controller = new AbortController()
    const model = new AbortController()
    const dispatch = vi
      .fn<typeof fetch>()
      .mockImplementation(
        (_url, init) =>
          new Promise((_, reject) =>
            init!.signal!.addEventListener('abort', () => reject(Error('stopped'))),
          ),
      )
    const body = bindMcp([entry], () => controller.signal, dispatch).body!
    await body.capabilities(scope)
    const req = execution(body)
    const pending = invoke(body, req, model.signal)
    expect((await body.inspect(req.executionId)).status).toBe('running')
    await expect(invoke(body)).rejects.toThrow()
    if (source === 'cancel') await body.cancel(req.executionId)
    else if (source === 'turn') controller.abort()
    else model.abort()
    expect(await pending).toMatchObject([{ type: 'failed', retryable: false }])
    expect((await body.inspect(req.executionId)).status).toBe('cancelled')
    expect(dispatch).toHaveBeenCalledOnce()
  }
})

test('legacy negotiation refuses unpinned versions, missing tools and invalid sessions before calling a tool', async () => {
  for (const mode of ['version', 'capability', 'session', 'notify', 'no-session', 'cleanup']) {
    const dispatch = vi.fn<typeof fetch>().mockImplementation(async (_url, init) => {
      if (init!.method === 'DELETE') throw Error('cleanup failed')
      const { id, method } = JSON.parse(String(init!.body))
      if (method === 'initialize') {
        const headers = new Headers()
        if (mode !== 'no-session')
          headers.set('mcp-session-id', mode === 'session' ? 'invalid session' : 'mock')
        return Response.json(
          {
            jsonrpc: '2.0',
            id,
            result: {
              protocolVersion: mode === 'version' ? 'other' : '2025-11-25',
              capabilities: mode === 'capability' ? {} : { tools: {} },
            },
          },
          { headers },
        )
      }
      if (method === 'notifications/initialized')
        return new Response(null, { status: mode === 'notify' ? 500 : 202 })
      return Response.json(successful(id))
    })
    const binding = bindMcp([{ ...entry, protocolVersion: '2025-11-25' }], turn(), dispatch)
    await binding.body!.capabilities(scope)
    const result = await invoke(binding.body!)
    const approved = mode === 'no-session' || mode === 'cleanup'
    expect(result[0]?.type).toBe(approved ? 'completed' : 'failed')
    const calls = dispatch.mock.calls.filter(([, init]) =>
      String(init!.body).includes('tools/call'),
    )
    expect(calls).toHaveLength(approved ? 1 : 0)
    if (mode === 'no-session') expect(dispatch).toHaveBeenCalledTimes(3)
  }
})

test('no MCP requests are dispatched for an already cancelled turn and the next turn takes a fresh signal', async () => {
  let controller = new AbortController()
  controller.abort()
  const dispatch = transport()
  const body = bindMcp([entry], () => controller.signal, dispatch).body!
  await body.capabilities(scope)
  const cancelled = execution(body)
  expect(await invoke(body, cancelled)).toMatchObject([{ type: 'failed', retryable: false }])
  expect(dispatch).not.toHaveBeenCalled()
  controller = new AbortController()
  const next = { ...scope, run: 'turn/2' }
  await body.capabilities(next)
  expect(await invoke(body, { ...execution(body), scope: next })).toMatchObject([
    { type: 'completed', result: 'mild' },
  ])
  expect(dispatch).toHaveBeenCalledOnce()
  await expect(invoke(body, cancelled)).rejects.toThrow()
})

test('receipt saturation rejects new executions without evicting a recorded write', async () => {
  const dispatch = transport()
  const body = bindMcp([entry], turn(), dispatch).body!
  await body.capabilities(scope)
  const first = execution(body)
  const result = await invoke(body, first)
  for (let i = 1; i < 256; i++) await invoke(body)
  await expect(invoke(body)).rejects.toThrow()
  expect(await invoke(body, first)).toEqual(result)
  expect(dispatch).toHaveBeenCalledTimes(256)
})

test('real HTTP never follows redirects, including same-origin redirects', async () => {
  let requests = 0
  const server = createServer((req, res) => {
    requests++
    if (req.url === '/mcp') res.writeHead(307, { Location: '/other' }).end()
    else res.writeHead(500).end()
  })
  servers.push(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/mcp'
  const body = bindMcp([{ ...entry, url }], turn()).body!
  await body.capabilities(scope)
  expect(await invoke(body)).toMatchObject([{ type: 'failed', retryable: false }])
  expect(requests).toBe(1)
})
