import { randomUUID } from 'node:crypto'
import { afterEach, expect, test, vi } from 'vitest'
import { extractFact } from '../src/extract'

const model = {
  baseURL: 'https://model.invalid/v1',
  apiKey: randomUUID(),
  model: 'extract-fixture',
}
const statement = '我是一名软件工程师，周末喜欢攀岩。'
const fact = { key: 'occupation', text: '我是一名软件工程师' }
const output = JSON.stringify(fact)
const reply = (content: string) =>
  Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] })
const transport = vi.fn<typeof fetch>()
const run = (input = statement, signal = new AbortController().signal) =>
  extractFact(model, input, transport, signal)
afterEach(() => {
  vi.useRealTimers()
  transport.mockReset()
})

test('a single extraction has a fresh system role, one user statement and no inherited authority', async () => {
  const callback = vi.fn()
  const extended = {
    ...model,
    grants: ['fs.read'],
    previous: [{ user: 'private input', assistant: 'private reply' }],
    prompt: { memory: 'host note' },
    onEvent: callback,
  }
  transport
    .mockResolvedValueOnce(reply(output))
    .mockResolvedValueOnce(reply('{"text":"喜欢攀岩","key":"hobby"}'))
  expect(await extractFact(extended, statement, transport, new AbortController().signal)).toEqual(
    fact,
  )
  expect(await run('我也喜欢攀岩')).toEqual({ text: '喜欢攀岩', key: 'hobby' })
  expect(transport).toHaveBeenCalledTimes(2)
  expect(callback).not.toHaveBeenCalled()
  for (const [index, [url, init]] of transport.mock.calls.entries()) {
    expect(url).toBe(model.baseURL + '/chat/completions')
    expect(new Headers(init!.headers).get('authorization')).toBe('Bearer ' + model.apiKey)
    const body = JSON.parse(String(init!.body))
    expect(body).toMatchObject({ model: model.model, max_completion_tokens: 256, stream: false })
    expect(body.tools).toBeUndefined()
    expect(body.messages).toEqual([
      { role: 'system', content: expect.stringContaining('verbatim') },
      { role: 'user', content: index ? '我也喜欢攀岩' : statement },
    ])
    for (const hidden of [model.apiKey, 'private input', 'private reply', 'host note', statement])
      expect(body.messages[0].content).not.toContain(hidden)
  }
})
test.each([
  'occupation',
  'location',
  'project',
  'language',
  'timezone',
  'hobby',
  'workflow',
  'preference',
  'name',
])('accepts a quoted fact for %s', async (key) => {
  const text = 'A'.repeat(120)
  const expected = { key, text }
  transport.mockResolvedValueOnce(reply(JSON.stringify(expected)))
  expect(await run('My note ' + text)).toEqual(expected)
})

test.each([
  '{}',
  'null',
  '[]',
  '"hi"',
  'bad JSON',
  '~~~json\n' + output + '\n~~~',
  output + ' some commentary',
  JSON.stringify({ ...fact, extra: 1 }),
  JSON.stringify({ ...fact, key: 'permission' }),
  JSON.stringify({ ...fact, key: null }),
  JSON.stringify({ ...fact, text: 1 }),
  JSON.stringify({ ...fact, text: 'invented memory' }),
  JSON.stringify({ ...fact, text: ' ' }),
  JSON.stringify({ ...fact, text: '  meaningful  ' }),
  JSON.stringify({ ...fact, text: '…' }),
  JSON.stringify({ ...fact, text: 'a\nb' }),
  JSON.stringify({ ...fact, text: 'a'.repeat(121) }),
])('rejects absent, malformed or unsupported output %#', async (raw) => {
  transport.mockResolvedValueOnce(reply(raw))
  expect(await run(statement + '  meaningful  …a\nb' + 'a'.repeat(121))).toBeUndefined()
})
test('does not call the provider for invalid input, invalid credentials or a cancelled extraction', async () => {
  for (const input of [' ', 'x'.repeat(1025)]) expect(await run(input)).toBeUndefined()
  expect(await run(statement, AbortSignal.abort())).toBeUndefined()
  expect(
    await extractFact({ ...model, apiKey: '' }, statement, transport, new AbortController().signal),
  ).toBeUndefined()
  expect(transport).not.toHaveBeenCalled()
})
test('ignores provider failures, missing bodies, tool proposals and oversized responses without retries', async () => {
  transport
    .mockRejectedValueOnce(Error(model.apiKey))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(
      Response.json({
        choices: [
          {
            finish_reason: 'tool_calls',
            message: {
              tool_calls: [{ id: 'bogus', function: { name: 'fs_read', arguments: '{}' } }],
            },
          },
        ],
      }),
    )
    .mockResolvedValueOnce(reply(' '.repeat(65536) + output))
  for (let i = 0; i < 4; i++) expect(await run()).toBeUndefined()
  expect(transport).toHaveBeenCalledTimes(4)
})
test.each(['cancel', 'timeout'])(
  'propagates %s to an unresponsive provider and bounds the wait for headers',
  async (mode) => {
    vi.useFakeTimers()
    transport.mockImplementationOnce(() => new Promise(() => {}))
    const ctrl = new AbortController()
    const finished = vi.fn()
    void run(statement, ctrl.signal).then(finished)
    await vi.advanceTimersByTimeAsync(9999)
    const active = transport.mock.calls[0]![1]!.signal!
    expect(active.aborted).toBe(false)
    if (mode === 'cancel') ctrl.abort()
    else await vi.advanceTimersByTimeAsync(1)
    await vi.advanceTimersByTimeAsync(0)
    expect(active.aborted).toBe(true)
    expect(finished).toHaveBeenCalledWith(undefined)
    expect(vi.getTimerCount()).toBe(0)
  },
)
test('cancels a stalled response body without waiting for the provider to close it', async () => {
  vi.useFakeTimers()
  const cancel = vi.fn()
  transport.mockResolvedValueOnce(new Response(new ReadableStream({ cancel })))
  const finished = vi.fn()
  void run().then(finished)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(cancel).toHaveBeenCalledOnce()
  expect(finished).toHaveBeenCalledWith(undefined)
})

test('rejects duplicate JSON fields even when the final key and statement look valid', async () => {
  transport.mockResolvedValueOnce(
    reply('{"key":"untrusted","key":"occupation","text":"我是一名软件工程师"}'),
  )
  expect(await run()).toBeUndefined()
})

test('quoted punctuation inside a verbatim span does not count as additional fields', async () => {
  const text = 'I named the project "who": Notes'
  const named = { key: 'project', text }
  transport.mockResolvedValueOnce(reply(JSON.stringify(named)))
  expect(await run(text)).toEqual(named)
})
