import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import type { ServerResponse } from 'node:http'
import { expect, test, vi } from 'vitest'
import { createBridge, type Sender } from '../src/index'
const session = randomUUID(),
  token = randomUUID(),
  apiKey = randomUUID()
const done = { type: 'done' as const, used: 4, steps: 1 }
const result = { ...done, output: 'ok' }
const tool = { type: 'tool' as const, name: 'arbitrary', args: { value: apiKey }, id: randomUUID() }
function fixture(send: Sender, options = {}) {
  const event = vi.fn(),
    finish = vi.fn(),
    begin = vi.fn(() => ({ event, finish }))
  const chunks: string[] = []
  const res = Object.assign(new EventEmitter(), {
    writeHead: vi.fn(),
    destroyed: false,
    write: (v: string) => chunks.push(v),
    end: vi.fn((v: string) => chunks.push(v)),
  })
  const bridge = createBridge({ send, history: { begin }, apiKey, token, ...options })
  const run = () => bridge.run(session, 'hello ' + token, res as unknown as ServerResponse)
  const lines = () => chunks.map((v) => JSON.parse(v))
  return { begin, event, finish, run, lines, res, bridge }
}
test('only relays the original user message and runtime events, with an inert redacted archive', async () => {
  const f = fixture(async (id, user, emit, signal) => {
    expect(id).toBe(session)
    expect(user).toBe('hello ' + token)
    expect(signal.aborted).toBe(false)
    emit({ type: 'thinking' })
    emit({ type: 'compacting' })
    emit({ type: 'reasoning', text: 'private' })
    emit(tool)
    emit({ type: 'result', id: tool.id, name: tool.name, result: apiKey })
    emit({ type: 'text', text: '<thi' })
    emit({ type: 'text', text: 'nk>secret</think>ok' })
    return result
  })
  await f.run()
  expect(f.lines()).toContainEqual(tool)
  expect(f.lines()).toContainEqual({ type: 'compacting' })
  expect(f.lines().at(-1)).toEqual(done)
  expect(f.begin).toHaveBeenCalledWith(session, 'hello [redacted]')
  expect(f.event.mock.calls.map(([e]) => e)).toEqual([
    { ...tool, args: { value: '[redacted]' } },
    { type: 'result', id: tool.id, name: tool.name, result: '[redacted]' },
    { type: 'text', text: 'ok' },
  ])
  expect(f.finish).toHaveBeenCalledWith(done, 'ok')
})
test('protects short credential tokens and filters incomplete or nested reasoning from the transcript', async () => {
  const output =
    'before<think>outer<thinking>inner</think>hidden</thinking></think> key keyring<analysis>hidden'
  const f = fixture(
    async (_, __, emit) => {
      emit({ type: 'text', text: output })
      return { ...result, output }
    },
    { apiKey: 'key' },
  )
  await f.run()
  expect(f.finish).toHaveBeenCalledWith(done, 'before [redacted] keyring')
})
test('passes failure codes through and never forwards exception bodies', async () => {
  const error = { type: 'error' as const, code: 'PROVIDER_AUTH' }
  const a = fixture(async () => error)
  await a.run()
  expect(a.lines()).toEqual([error])
  const b = fixture(async () => {
    throw Error('secret')
  })
  await b.run()
  expect(b.lines()).toEqual([{ type: 'error', code: 'RUN_FAILED' }])
  const c = fixture(async () => ({ ...result, output: '<think>only' }))
  await c.run()
  expect(c.lines().at(-1).code).toBe('PROVIDER_RESPONSE')
})
test('failed history start never dispatches the message', async () => {
  const send = vi.fn(async () => result)
  const f = fixture(send)
  f.begin.mockImplementationOnce(() => {
    throw Error()
  })
  await f.run()
  expect(f.lines()).toEqual([{ error: 'HISTORY_UNAVAILABLE' }])
  expect(send).not.toHaveBeenCalled()
  expect(f.bridge.busySession(session)).toBe(false)
})
test.each(['chunk', 'flush', 'finish'])('a %s failure cannot appear as a success', async (key) => {
  const f = fixture(async (_, __, emit) => {
    emit(key === 'chunk' ? tool : { type: 'text', text: 'ok' })
    return result
  })
  const method = key === 'finish' ? f.finish : f.event
  method.mockImplementationOnce(() => {
    throw Error()
  })
  await f.run()
  expect(f.lines().at(-1)).toEqual({ type: 'error', code: 'HISTORY_UNAVAILABLE' })
})
test('oversized streams end without forwarding the overflowing event', async () => {
  const f = fixture(
    async (_, __, emit) => {
      emit(tool)
      return result
    },
    { maxBytes: 12 },
  )
  await f.run()
  expect(f.lines()).toEqual([{ type: 'error', code: 'OUTPUT_LIMIT' }])
})
test.each(['STREAM_IDLE', 'STREAM_IDLE_TOOL', 'TIMEOUT', 'DISCONNECTED'])(
  'cancels a stalled connection on %s',
  async (code) => {
    const f = fixture(
      async (_, __, emit, signal) => {
        if (code === 'STREAM_IDLE_TOOL') emit(tool)
        await new Promise((resolve) => signal.addEventListener('abort', resolve))
        emit({ type: 'text', text: 'late' })
        return result
      },
      { idleMs: 40, turnMs: code === 'TIMEOUT' ? 5 : 200 },
    )
    const pending = f.run()
    expect(f.bridge.busySession(session)).toBe(true)
    if (code === 'DISCONNECTED') {
      f.res.destroyed = true
      f.res.emit('close')
    }
    await f.bridge.drained()
    await pending
    expect(f.finish).toHaveBeenCalledWith({ type: 'error', code }, undefined)
    expect(f.res.end).toHaveBeenCalledTimes(code === 'DISCONNECTED' ? 0 : 1)
    expect(f.bridge.busySession(session)).toBe(false)
  },
)
test('repeated compaction notices keep a quiet connection open', async () => {
  const f = fixture(
    async (_, __, emit) => {
      for (let i = 0; i < 6; i++) {
        emit({ type: 'compacting' })
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      return result
    },
    { idleMs: 60, turnMs: 2000 },
  )
  await f.run()
  expect(f.lines().at(-1)).toEqual(done)
  expect(f.event).not.toHaveBeenCalled()
})
test('a review may wait past model idle while the overall deadline stays active', async () => {
  const f = fixture(
    async (_, __, emit, signal) => {
      emit({ ...tool, type: 'approval' })
      await new Promise((resolve) => signal.addEventListener('abort', resolve))
      return result
    },
    { turnMs: 45, idleMs: 5 },
  )
  await f.run()
  expect(f.lines().at(-1).code).toBe('TIMEOUT')
})
