import { afterEach, expect, test, vi } from 'vitest'
import {
  approve,
  attachAgent,
  probe,
  runAgent,
  stopAgent,
  type AgentConfig,
  type AgentEvent,
} from '../src/conversation/agent'

const config: AgentConfig = { url: 'https://agent.example/bridge/', token: 'x'.repeat(32) }
const session = '91c86744-9082-4f7e-a4ed-01cbda2b8deb'
const info = { name: 'Friday', model: 'fixture', tools: ['fs.read', 'fs.write'] }
const transport = vi.fn<typeof fetch>()
function respond(response: Response) {
  vi.stubGlobal('fetch', transport)
  transport.mockResolvedValueOnce(response)
}
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  transport.mockReset()
})

test('probe keeps owner credentials in one header and only returns public metadata', async () => {
  respond(Response.json({ ...info, secret: 'omit' }))
  expect(await probe(config)).toEqual(info)
  expect(transport).toHaveBeenCalledExactlyOnceWith(
    'https://agent.example/bridge/v1/info',
    expect.objectContaining({
      method: 'GET',
      redirect: 'error',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      signal: expect.any(AbortSignal),
      headers: expect.objectContaining({ Authorization: 'Bearer ' + config.token }),
    }),
  )
})

test.each([
  'http://localhost:8788',
  'http://127.0.0.1',
  'http://[::1]:8000',
  'https://chat.example/agent',
  'https://host/a/b/',
])('allow trusted endpoint form %s', async (url) => {
  respond(Response.json(info))
  await probe({ ...config, url })
  expect(transport.mock.calls[0]![0]).toBe(url.replace(/\/$/, '') + '/v1/info')
})

test.each([
  'http://agent.example',
  'http://localhost.attacker.example',
  'http://127.0.0.1.example',
  'https://bob:pw@agent.example',
  'https://agent.example/?token=secret',
  'https://agent.example/#fake',
  'not a url',
  'ftp://localhost',
  '//agent.example',
  'https://[broken',
  'https://agent.example/a/../b',
  'https://agent.example/%2e%2e/b',
])('reject %s before sending credentials', async (url) => {
  vi.stubGlobal('fetch', transport)
  await expect(probe({ ...config, url })).rejects.toThrow('Use HTTPS or a loopback URL')
  expect(transport).not.toHaveBeenCalled()
})

test.each(['', 'x'.repeat(31), config.token + '\r\ny'])(
  'reject invalid tokens %#',
  async (token) => {
    vi.stubGlobal('fetch', transport)
    await expect(probe({ ...config, token })).rejects.toThrow('Check the agent token')
    expect(transport).not.toHaveBeenCalled()
  },
)
test.each([
  {},
  null,
  { ...info, name: ' ' },
  { ...info, model: 1 },
  { ...info, tools: [null] },
  { ...info, tools: 'shell' },
])('reject malformed agent info %#', async (data) => {
  respond(Response.json(data))
  await expect(probe(config)).rejects.toThrow('Invalid agent response')
})

test.each([
  [401, 'Check the agent token'],
  [403, 'Check the agent token'],
  [500, 'Agent request failed'],
] as const)('safe HTTP error for status %i', async (status, message) => {
  respond(new Response(config.token, { status }))
  await expect(probe(config)).rejects.toThrow(message)
})
test('does not forward raw transport errors', async () => {
  vi.stubGlobal('fetch', transport)
  transport.mockRejectedValueOnce(new Error(config.token))
  await expect(probe(config)).rejects.toThrow(/^Could not reach the agent\.$/)
})
test.each([
  new Response('Hello'),
  new Response('{', { headers: { 'Content-Type': 'application/json' } }),
])('reject invalid response body %#', async (response) => {
  respond(response)
  await expect(probe(config)).rejects.toThrow('Invalid agent response')
})
test('an expired timeout fails before a request is sent', async () => {
  vi.stubGlobal('fetch', transport)
  vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(AbortSignal.abort())
  await expect(probe(config)).rejects.toThrow('Agent request timed out')
  expect(transport).not.toHaveBeenCalled()
})
test('cancellation takes precedence over protocol failures', async () => {
  vi.stubGlobal('fetch', transport)
  await expect(probe(config, AbortSignal.abort('private'))).rejects.toMatchObject({
    name: 'AbortError',
  })
  expect(transport).not.toHaveBeenCalled()
})

const id = 'bce85253-626e-4395-8421-422925872549'
test.each([false, true])('approval %s is session bound', async (allow) => {
  respond(Response.json({ ok: true }))
  await approve(config, session, id, allow)
  expect(transport).toHaveBeenCalledExactlyOnceWith(
    'https://agent.example/bridge/v1/approve',
    expect.objectContaining({
      method: 'POST',
      headers: { Authorization: 'Bearer ' + config.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ session, id, allow }),
    }),
  )
})
test.each([
  ['bad', id, true],
  [session, 'bad', false],
  [session, id, 'false'],
] as const)('reject malformed approval %#', async (s, action, allow) => {
  vi.stubGlobal('fetch', transport)
  await expect(approve(config, s, action, allow as boolean)).rejects.toThrow('Invalid approval')
  expect(transport).not.toHaveBeenCalled()
})
test.each([null, {}, { ok: false }])('reject missing acknowledgement %#', async (data) => {
  respond(Response.json(data))
  await expect(approve(config, session, id, true)).rejects.toThrow('Invalid agent response')
})
test('reports stale approval', async () => {
  respond(Response.json({ error: 'NO_APPROVAL' }, { status: 409 }))
  await expect(approve(config, session, id, true)).rejects.toThrow('Approval has expired')
})

const call = { id, name: 'fs.write', args: { path: 'test.txt', text: '你好' } }
const done = { type: 'done', used: 12, steps: 2 } as const
const events: AgentEvent[] = [
  { type: 'thinking' },
  { type: 'reasoning', text: '考える' },
  { type: 'tool', ...call },
  { type: 'approval', ...call },
  { type: 'result', id, name: call.name, result: '', failed: true },
  { type: 'system', text: 'Condensing…' },
  { type: 'text', text: 'OK 👩🏻‍🚀' },
  done,
]
const stream = (body: BodyInit | null) =>
  new Response(body, { headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' } })
const run = (
  onEvent: (event: AgentEvent) => void = vi.fn(),
  signal = new AbortController().signal,
) => runAgent(config, session, 'hello', onEvent, signal)

test('streams each typed event in order across arbitrary byte boundaries including UTF-8', async () => {
  const bytes = new TextEncoder().encode(
    '\r\n' + events.map((e) => JSON.stringify({ ...e, extra: 'ignore' })).join('\r\n'),
  )
  respond(
    stream(
      new ReadableStream({
        start(controller) {
          for (const byte of bytes) controller.enqueue(Uint8Array.of(byte))
          controller.close()
        },
      }),
    ),
  )
  const received: AgentEvent[] = []
  await run((event) => received.push(event))
  expect(received).toEqual(events)
  expect(transport).toHaveBeenCalledExactlyOnceWith(
    'https://agent.example/bridge/v1/run',
    expect.objectContaining({
      method: 'POST',
      headers: { Authorization: 'Bearer ' + config.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ session, message: 'hello' }),
    }),
  )
})
test.each([
  'DENIED',
  'TIMEOUT',
  'RUN_FAILED',
  'BODY_UNAVAILABLE',
  'STEP_LIMIT_REACHED',
  'BUDGET_EXHAUSTED',
  'CONTEXT_LIMIT',
  'OUTPUT_LIMIT',
  'PROVIDER_AUTH',
  'PROVIDER_RATE_LIMIT',
  'PROVIDER_UNAVAILABLE',
  'PROVIDER_RESPONSE',
  'PROVIDER_REQUEST',
  'PROVIDER_NETWORK',
])('error %s ends a stream immediately', async (code) => {
  const error = { type: 'error', code }
  respond(stream(JSON.stringify(error) + '\n' + JSON.stringify(done)))
  const receive = vi.fn()
  await run(receive)
  expect(receive).toHaveBeenCalledExactlyOnceWith(error)
})
test.each([
  ['x', 'hello'],
  [session, '  '],
  [session, 'x'.repeat(12001)],
])('reject bad run request %#', async (s, msg) => {
  vi.stubGlobal('fetch', transport)
  await expect(runAgent(config, s!, msg!, vi.fn(), new AbortController().signal)).rejects.toThrow(
    'Invalid agent request',
  )
  expect(transport).not.toHaveBeenCalled()
})
test('reports busy agent', async () => {
  respond(Response.json({ error: 'BUSY' }, { status: 409 }))
  await expect(run()).rejects.toThrow('Agent is busy')
})
test.each([
  null,
  [],
  {},
  { type: 'unknown' },
  { type: 'reasoning', text: 1 },
  { type: 'text', text: null },
  { type: 'reasoning' },
  { type: 'error', code: 123 },
  { type: 'error', code: '' },
  { type: 'system', text: 1 },
  { type: 'approval', ...call, id: 'not UUID' },
  { type: 'tool', ...call, name: ' ' },
  { type: 'tool', ...call, args: true },
  { type: 'approval', ...call, args: { key: 1 } },
  { type: 'result', ...call, result: 1 },
  { ...done, used: -1 },
  { ...done, steps: 0.4 },
  { ...done, used: '1' },
  { type: 'error', code: 'private details should not be displayed' },
])('never dispatch invalid events %#', async (data) => {
  respond(stream(JSON.stringify(data) + '\n' + JSON.stringify(done)))
  const receive = vi.fn()
  await expect(run(receive)).rejects.toThrow('Invalid agent response')
  expect(receive).not.toHaveBeenCalled()
})
test.each([
  null,
  '',
  '\n',
  '{',
  '{"type":"thinking"}\n',
  new Uint8Array([0xff]),
  'x'.repeat(2 ** 21),
])('reject broken or incomplete streams %#', async (data) => {
  respond(stream(data))
  await expect(run()).rejects.toThrow('Invalid agent response')
})
test('keeps the optional wording of the agent and drops it when malformed', async () => {
  const note = { type: 'approval', ...call, title: 'Shell', note: 'Leaves the workspace' }
  const error = { type: 'error', code: 'NEW_CODE', text: 'Try later.', retry: true }
  respond(
    stream([note, { ...note, title: 1, note: '' }, error].map((e) => JSON.stringify(e)).join('\n')),
  )
  const received: AgentEvent[] = []
  await run((event) => received.push(event))
  expect(received).toEqual([note, { type: 'approval', ...call }, error])
  respond(stream(JSON.stringify({ ...error, text: {}, retry: 'yes' })))
  await run((event) => received.push(event))
  expect(received.at(-1)).toEqual({ type: 'error', code: 'NEW_CODE' })
})
test('terminal events release open readers without waiting for a network close', async () => {
  const cancel = vi.fn()
  respond(
    stream(
      new ReadableStream({
        start(c) {
          c.enqueue(new TextEncoder().encode(JSON.stringify(done) + '\n'))
        },
        cancel,
      }),
    ),
  )
  await run()
  expect(cancel).toHaveBeenCalledTimes(1)
})
test('external cancellation wakes up blocked readers', async () => {
  const abort = new AbortController()
  const cancel = vi.fn()
  const body = new ReadableStream<Uint8Array>({ cancel })
  respond(stream(body))
  const result = run(vi.fn(), abort.signal)
  await vi.waitFor(() => expect(body.locked).toBe(true))
  abort.abort()
  await expect(result).rejects.toMatchObject({ name: 'AbortError' })
  expect(cancel).toHaveBeenCalledTimes(1)
  expect(body.locked).toBe(false)
})
test('cancellation stops dispatch inside the same chunk', async () => {
  const abort = new AbortController()
  const receive = vi.fn(() => abort.abort())
  respond(stream(events.map((e) => JSON.stringify(e)).join('\n') + '\n'))
  await expect(run(receive, abort.signal)).rejects.toMatchObject({ name: 'AbortError' })
  expect(receive).toHaveBeenCalledTimes(1)
})
test('probe caps untrusted information before use', async () => {
  respond(Response.json({ ...info, name: 'x'.repeat(2 ** 16) }))
  await expect(probe(config)).rejects.toThrow('Invalid agent response')
})

test('a broken stream is reported safely even if reader cleanup rejects', async () => {
  respond(
    stream(
      new ReadableStream({
        start(c) {
          c.error(new Error(config.token))
        },
      }),
    ),
  )
  await expect(run()).rejects.toThrow(/^Could not reach the agent\.$/)
})

test('rejects an invalid UUID variant just as the bridge does', async () => {
  vi.stubGlobal('fetch', transport)
  await expect(
    approve(config, session, '0'.repeat(8) + '-0000-0000-0000-000000000000', true),
  ).rejects.toThrow('Invalid approval')
  expect(transport).not.toHaveBeenCalled()
})

test('ignores empty model deltas but preserves spaces and line breaks until the terminal event', async () => {
  const frames = [
    { type: 'thinking' },
    { type: 'reasoning', text: '' },
    { type: 'text', text: '' },
    { type: 'reasoning', text: '  ' },
    { type: 'text', text: '\n' },
    { type: 'text', text: 'Hello' },
    { type: 'text', text: '' },
    done,
  ]
  respond(stream(frames.map((event) => JSON.stringify(event)).join('\n')))
  const received: AgentEvent[] = []
  await run((event) => received.push(event))
  expect(received).toEqual([
    { type: 'thinking' },
    { type: 'reasoning', text: '  ' },
    { type: 'text', text: '\n' },
    { type: 'text', text: 'Hello' },
    done,
  ])
})

test.each(['text', 'reasoning'])('an empty %s delta never terminates a turn', async (type) => {
  respond(stream(JSON.stringify({ type, text: '' })))
  const receive = vi.fn()
  await expect(run(receive)).rejects.toMatchObject({ code: 'TRUNCATED_RESPONSE' })
  expect(receive).not.toHaveBeenCalled()
})

test('reports local persistence failures before or during a run, isolating other service failures', async () => {
  const local = { ...config, personal: true as const }
  const emit = vi.fn()
  const send = () => runAgent(local, session, 'hello', emit, new AbortController().signal)
  respond(Response.json({ error: 'HISTORY_UNAVAILABLE' }, { status: 503 }))
  await expect(send()).rejects.toMatchObject({ code: 'HISTORY_UNAVAILABLE' })
  respond(Response.json({ error: 'WORKSPACE_UNAVAILABLE' }, { status: 503 }))
  await expect(send()).rejects.toMatchObject({ code: 'HTTP_ERROR' })
  respond(new Response('not JSON', { status: 503 }))
  await expect(send()).rejects.toMatchObject({ code: 'HTTP_ERROR' })
  respond(Response.json({ error: 'HISTORY_UNAVAILABLE' }, { status: 503 }))
  await expect(run()).rejects.toMatchObject({ code: 'HTTP_ERROR' })
  const error = { type: 'error', code: 'HISTORY_UNAVAILABLE' }
  respond(stream(JSON.stringify(error)))
  await send()
  expect(emit).toHaveBeenCalledExactlyOnceWith(error)
})

test.each(['probe', 'run'])('a %s ends even if fetch ignores its signal', async (kind) => {
  vi.stubGlobal('fetch', transport)
  transport.mockImplementationOnce(() => new Promise(() => {}))
  const control = new AbortController()
  if (kind === 'probe') vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(control.signal)
  const failure = vi.fn()
  const pending = (kind === 'run' ? run(vi.fn(), control.signal) : probe(config)).catch(failure)
  await vi.waitFor(() => expect(transport).toHaveBeenCalledOnce())
  control.abort()
  await pending
  expect(transport.mock.calls[0]![1]!.signal!.aborted).toBe(true)
  expect(failure).toHaveBeenCalledWith(
    expect.objectContaining(kind === 'run' ? { name: 'AbortError' } : { code: 'TIMEOUT' }),
  )
})

test('a turn has no timer or size limit of its own', async () => {
  vi.useFakeTimers()
  const limit = vi.spyOn(AbortSignal, 'timeout')
  let writer!: ReadableStreamDefaultController<Uint8Array>
  respond(stream(new ReadableStream<Uint8Array>({ start: (c) => void (writer = c) })))
  const push = (event: AgentEvent) =>
    writer.enqueue(new TextEncoder().encode(JSON.stringify(event) + '\n'))
  const receive = vi.fn()
  const result = run(receive)
  await vi.advanceTimersByTimeAsync(600 * 60_000)
  push({ type: 'approval', ...call })
  await vi.advanceTimersByTimeAsync(300 * 60_000)
  for (let i = 0; i < 3; i++) push({ type: 'text', text: 'x'.repeat(2 ** 20) })
  push(done)
  await result
  expect(receive).toHaveBeenCalledTimes(5)
  expect(receive).toHaveBeenLastCalledWith(done)
  expect(limit).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

test('validates message identifiers and supports authoritative drafts, resets and recovery', async () => {
  const start = {
    type: 'start',
    turnId: session,
    userId: crypto.randomUUID(),
    messageId: crypto.randomUUID(),
    createdAt: 1,
  }
  for (const last of [
    { type: 'done', output: 'final' },
    { type: 'error', code: 'FAIL', resume: 'continue' },
  ]) {
    const frames = [start, { type: 'reset' }, last]
    respond(stream(frames.map((e) => JSON.stringify(e)).join('\n')))
    const received: AgentEvent[] = []
    await run((e) => received.push(e))
    expect(received).toEqual(frames)
  }
  for (const prop of ['turnId', 'userId', 'messageId', 'createdAt']) {
    respond(stream(JSON.stringify({ ...start, [prop]: null })))
    await expect(run(vi.fn())).rejects.toMatchObject({ code: 'INVALID_RESPONSE' })
  }
})

test('attach follows a running turn over the same event stream', async () => {
  respond(stream(events.map((e) => JSON.stringify(e)).join('\n')))
  const received: AgentEvent[] = []
  expect(
    await attachAgent(
      config,
      session,
      (event) => received.push(event),
      new AbortController().signal,
    ),
  ).toBe(true)
  expect(received).toEqual(events)
  expect(transport).toHaveBeenCalledExactlyOnceWith(
    'https://agent.example/bridge/v1/attach',
    expect.objectContaining({
      method: 'POST',
      headers: { Authorization: 'Bearer ' + config.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ session }),
    }),
  )
})
test('attach reports a turn that is no longer running by returning false', async () => {
  respond(Response.json({ error: 'NOT_RUNNING' }, { status: 404 }))
  expect(await attachAgent(config, session, vi.fn(), new AbortController().signal)).toBe(false)
})
test('attach rejects an invalid session before sending a request', async () => {
  vi.stubGlobal('fetch', transport)
  await expect(attachAgent(config, 'bad', vi.fn(), new AbortController().signal)).rejects.toThrow(
    'Invalid agent request',
  )
  expect(transport).not.toHaveBeenCalled()
})
test('stop asks the host to end a running turn', async () => {
  respond(Response.json({ ok: true }))
  await stopAgent(config, session)
  expect(transport).toHaveBeenCalledExactlyOnceWith(
    'https://agent.example/bridge/v1/stop',
    expect.objectContaining({
      method: 'POST',
      headers: { Authorization: 'Bearer ' + config.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ session }),
    }),
  )
})
test('stop rejects invalid sessions and missing acknowledgements', async () => {
  vi.stubGlobal('fetch', transport)
  await expect(stopAgent(config, 'bad')).rejects.toThrow('Invalid agent request')
  expect(transport).not.toHaveBeenCalled()
  respond(Response.json({ ok: false }))
  await expect(stopAgent(config, session)).rejects.toThrow('Invalid agent response')
})
test('attach caps a response without events or errors safely', async () => {
  respond(stream(''))
  await expect(
    attachAgent(config, session, vi.fn(), new AbortController().signal),
  ).rejects.toMatchObject({ code: 'TRUNCATED_RESPONSE' })
})

test('a personal submission carries a fresh request ID before the host accepts the message', async () => {
  const send = async () => {
    respond(stream(JSON.stringify({ type: 'done', output: 'hello' })))
    await runAgent(
      { ...config, personal: true },
      session,
      'hello',
      vi.fn(),
      new AbortController().signal,
    )
    return JSON.parse(String(transport.mock.calls.at(-1)![1]!.body)).requestId
  }
  const id = await send()
  expect(id).toMatch(/^[0-9a-f-]{36}$/)
  expect(await send()).not.toBe(id)
})

test('personal runs include validated image parts', async () => {
  const part = {
    type: 'x-image' as const,
    id: '11111111-1111-4111-8111-111111111111',
    key: 'a'.repeat(43),
    iv: 'b'.repeat(16),
    mime: 'image/png' as const,
    width: 10,
    height: 20,
  }
  respond(stream(JSON.stringify(done)))
  await runAgent(
    { ...config, personal: true },
    session,
    '[图片]',
    vi.fn(),
    new AbortController().signal,
    [part],
  )
  expect(JSON.parse(String(transport.mock.calls[0]![1]!.body))).toMatchObject({
    session,
    message: '[图片]',
    parts: [part],
  })
})
