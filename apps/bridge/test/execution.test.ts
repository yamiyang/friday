import { randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createFridaySession, type Body, type BodyRequest } from '@friday/agent'
import { afterEach, expect, test, vi } from 'vitest'
import { execution } from '../src/execution'

const catalog = [
  {
    id: 'lookup',
    name: 'Lookup',
    tool: 'find',
    fields: ['query'],
    url: 'https://example.invalid/mcp',
  },
]
const roots: string[] = []
async function workspace() {
  const root = await mkdtemp(join(tmpdir(), 'friday-execution-'))
  roots.push(root)
  return root
}
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})
const turn = () => new AbortController().signal
const mcpMock = () =>
  vi.fn<typeof fetch>(async (_url, init) => {
    const { id } = JSON.parse(String(init!.body))
    return Response.json({
      jsonrpc: '2.0',
      id,
      result: { content: [{ type: 'text', text: 'matched' }] },
    })
  })

test('only an explicit workspace grants local access, with opt-in terminal and fresh session bindings', async () => {
  expect(execution(undefined, true, [], turn)).toEqual({})
  expect(() => execution('', true, [], turn)).toThrow('INVALID_ROOT')
  const mcp = execution(undefined, true, catalog, turn, mcpMock())
  expect(mcp.grants).toEqual(['mcp.lookup'])
  expect(await mcp.body!.capabilities(mcp.scope!)).toEqual(mcp.grants)
  const root = await workspace()
  const files = execution(root, false, [], turn)
  const other = execution(root, false, [], turn)
  expect(files.grants).toEqual(['fs.read', 'fs.write'])
  expect(files.reviewReads).toBe(true)
  expect(files.tools).toEqual([])
  expect(await files.body!.capabilities(files.scope!)).toEqual(files.grants)
  expect(files.scope!.tenant).toBe('local')
  expect(files.scope!.session).not.toEqual(other.scope!.session)
  expect(files.scope!.run).not.toEqual(other.scope!.run)
  expect(files.body!.id).not.toEqual(other.body!.id)
  await expect(files.body!.capabilities(other.scope!)).rejects.toThrow()
  const invalid = { ...files.scope!, run: [files.scope!.run] } as unknown as BodyRequest['scope']
  await expect(files.body!.capabilities(invalid)).rejects.toThrow()
})

const usage = { completion_tokens: 2, prompt_tokens: 3 }
function tool(name: string, args: Record<string, string>) {
  const call = { id: name, type: 'function', function: { name, arguments: JSON.stringify(args) } }
  return Response.json({
    choices: [{ finish_reason: 'tool_calls', message: { tool_calls: [call] } }],
    usage,
  })
}
const done = () =>
  Response.json({ choices: [{ finish_reason: 'stop', message: { content: 'ok' } }], usage })

test('the SDK can review and execute file, terminal and MCP tools in one session across turns', async () => {
  const root = await workspace()
  const transport = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(tool('fs_write', { path: 'demo.txt', content: 'sample' }))
    .mockResolvedValueOnce(tool('fs_read', { path: 'demo.txt' }))
    .mockResolvedValueOnce(tool('sandbox_exec', { command: 'cat demo.txt' }))
    .mockResolvedValueOnce(done())
    .mockResolvedValueOnce(tool('mcp_lookup', { query: 'abc' }))
    .mockResolvedValueOnce(done())
  const mcp = mcpMock()
  const review = vi.fn(async (_action: BodyRequest['action']) => true)
  const session = createFridaySession({
    baseURL: 'https://model.invalid/v1',
    model: 'mock',
    apiKey: 'fake',
    transport,
    ...execution(root, true, catalog, turn, mcp),
  })
  const first = await session.send('test tools', review)
  expect(first.status).toBe('completed')
  expect(first.history.map((item) => item.result)).toEqual(['written', 'sample', 'sample\nexit=0'])
  expect(await readFile(join(root, 'demo.txt'), 'utf8')).toBe('sample')
  const second = await session.send('look this up', review)
  expect(second.status).toBe('completed')
  expect(second.history.map((item) => item.result)).toEqual(['matched'])
  expect(review.mock.calls.map(([action]) => action.name)).toEqual([
    'fs.write',
    'fs.read',
    'sandbox.exec',
    'mcp.lookup',
  ])
  expect(JSON.parse(String(mcp.mock.calls[0]![1]!.body)).params).toMatchObject({
    name: 'find',
    arguments: { query: 'abc' },
  })
})

const hex = () => randomBytes(32).toString('hex')
const read = { name: 'fs.read', args: { path: 'demo.txt' } }
const lookup = { name: 'mcp.lookup', args: { query: 'abc' } }
function request(
  body: Body,
  scope: BodyRequest['scope'],
  action: BodyRequest['action'] = read,
): BodyRequest {
  const operationId = hex()
  return {
    version: 1,
    bodyId: body.id,
    scope,
    manifestDigest: hex(),
    executionId: operationId + '/1',
    operationId,
    attempt: 1,
    action,
  }
}
async function invoke(body: Body, req: BodyRequest, signal = turn()) {
  const events = []
  for await (const event of body.execute(req, signal)) events.push(event)
  return events
}
async function fixture(signal = turn, transport = mcpMock()) {
  const options = execution(await workspace(), false, catalog, signal, transport)
  return { body: options.body!, scope: options.scope!, transport }
}

test('discovery and dispatch reject other owners, stale runs, swapped bodies and unauthorized tools', async () => {
  const { body, scope, transport } = await fixture()
  const req = request(body, scope, lookup)
  await expect(invoke(body, req)).rejects.toThrow()
  for (const key of ['session', 'workspace', 'tenant', 'principal', 'run']) {
    const foreign = { ...scope, [key]: 'other' }
    await expect(body.capabilities(foreign)).rejects.toThrow()
  }
  await body.capabilities(scope)
  for (const change of [
    { scope: { ...scope, tenant: 'other' } },
    { bodyId: 'other' },
    { executionId: 'malformed' },
    { action: { name: 'sandbox.exec', args: { command: 'pwd' } } },
  ])
    await expect(invoke(body, { ...req, ...change })).rejects.toThrow()
  await body.capabilities({ ...scope, run: scope.run + '/1' })
  await expect(invoke(body, req)).rejects.toThrow()
  expect(transport).not.toHaveBeenCalled()
})

test('receipts stay with the original delegate, including after replay and late cancellation', async () => {
  const { body, scope, transport } = await fixture()
  await body.capabilities(scope)
  for (const [action, result] of [
    [read, 'NOT_FOUND'],
    [lookup, 'matched'],
  ] as const) {
    const req = request(body, scope, action)
    const { executionId } = req
    expect(await body.inspect(executionId)).toEqual({ executionId, status: 'unknown' })
    const events = await invoke(body, req)
    expect(events).toEqual([{ executionId, type: 'completed', result }])
    expect(await invoke(body, req)).toEqual(events)
    await expect(
      invoke(body, { ...req, action: action === read ? lookup : read }),
    ).rejects.toThrow()
    await body.cancel(executionId)
    expect(await body.inspect(executionId)).toEqual({ executionId, status: 'completed', result })
  }
  expect(transport).toHaveBeenCalledTimes(1)
})

test('a new turn uses its own signal and the SDK signal also stops local dispatch', async () => {
  let controller = new AbortController()
  const { body, scope } = await fixture(() => controller.signal)
  await body.capabilities(scope)
  controller.abort()
  await expect(invoke(body, request(body, scope))).rejects.toThrow()
  controller = new AbortController()
  await expect(invoke(body, request(body, scope), AbortSignal.abort())).rejects.toThrow()
  expect(await invoke(body, request(body, scope))).toMatchObject([{ type: 'completed' }])
})

test('aborting the bridge turn cancels a running local terminal command', async () => {
  const controller = new AbortController()
  const options = execution(await workspace(), true, [], () => controller.signal)
  const body = options.body!
  await body.capabilities(options.scope!)
  const req = request(body, options.scope!, { name: 'sandbox.exec', args: { command: 'sleep 2' } })
  const pending = invoke(body, req)
  const { executionId } = req
  expect(await body.inspect(executionId)).toEqual({ executionId, status: 'running' })
  controller.abort()
  expect(await pending).toEqual([{ executionId, type: 'failed', retryable: false }])
  expect(await body.inspect(executionId)).toEqual({ executionId, status: 'cancelled' })
})

test('cancelling a live MCP execution reaches the active delegate and preserves its receipt', async () => {
  const transport = vi.fn<typeof fetch>(
    async (_url, init) =>
      new Promise((_resolve, reject) => {
        init!.signal!.addEventListener('abort', () => reject(Error('cancelled')), { once: true })
      }),
  )
  const { body, scope } = await fixture(turn, transport)
  await body.capabilities(scope)
  const req = request(body, scope, lookup)
  const pending = invoke(body, req)
  const { executionId } = req
  expect(await body.inspect(executionId)).toEqual({ executionId, status: 'running' })
  await body.cancel(executionId)
  expect(await pending).toEqual([{ executionId, type: 'failed', retryable: false }])
  expect(await body.inspect(executionId)).toEqual({ executionId, status: 'cancelled' })
})

test('a bounded ledger fences early cancellation without evicting previously completed requests', async () => {
  const { body, scope, transport } = await fixture()
  await body.capabilities(scope)
  const first = request(body, scope, lookup)
  const expected = await invoke(body, first)
  const cancelled = request(body, scope)
  await body.cancel(cancelled.executionId)
  await body.cancel(cancelled.executionId)
  expect(await body.inspect(cancelled.executionId)).toMatchObject({ status: 'cancelled' })
  await expect(invoke(body, cancelled)).rejects.toThrow()
  await expect(body.cancel('bad')).rejects.toThrow()
  await expect(body.inspect('bad')).rejects.toThrow()
  for (let i = 2; i < 256; i++) await body.cancel(request(body, scope).executionId)
  await expect(invoke(body, request(body, scope))).rejects.toThrow('FULL')
  expect(await invoke(body, first)).toEqual(expected)
  expect(transport).toHaveBeenCalledTimes(1)
})
